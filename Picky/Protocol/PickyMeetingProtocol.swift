//
//  PickyMeetingProtocol.swift
//  Picky
//
//  Wire models for meeting mode (docs/meeting-mode-plan.md, docs/meeting-mode-implementation.md). Like the inbox, the Host
//  answers the meeting commands itself and never forwards them to a daemon. A client opts in by naming `meetings` in
//  `registerAppCapabilities`; the Host then sends `meetingsSnapshot` (every meeting without transcripts) when it registers and
//  after every change. Every user command is answered with `meetingCommandResult { commandId, ... }` and an `ack`, or with an
//  `error` whose code is one of `PickyMeetingErrorCode`.
//
//  The desktop app also names `meetingWorker`. The Host then sends it the capture and transcription work
//  (`meetingCaptureRequested`, `meetingTranscriptionRequested`, `meetingTranscriptionCancelled`, `meetingRecoveryRequested`), and the app answers with
//  `reportMeetingCapture`, `submitMeetingTranscript`, and `failMeetingTranscript`, each naming the meeting's `generation`.
//
//  The TypeScript side is agentd/src/domain/meeting.ts and agentd/src/host/meeting-protocol.ts. Fixtures:
//  contracts/meetings/*.json.
//
//  Virtual meetings (a spoken 1:1 with a persona) add their types and commands in PickyMeetingVirtualProtocol.swift.
//

import Foundation

// MARK: - Records

/// `planned`: an upcoming meeting with no audio yet. `recording`/`paused`: the app is capturing it. `transcribing`: the app is
/// turning its audio into text. `waitingApp`: transcription needs the app, which is not connected. `summarizing`: the primary is
/// writing the notes. `ready`: notes and actions exist. `failed`: the last step failed and `failure` says why.
nonisolated enum PickyMeetingStatus: String, Codable, Equatable, Sendable {
    case planned, recording, paused, transcribing, waitingApp, summarizing, ready, failed
}

/// `virtual`: a spoken conversation with Picky wearing a persona (docs/virtual-meeting-plan.md). It records like a recorded meeting
/// (`recording`, `paused`), its transcript is written while it runs, and it goes from the end of the capture straight to `summarizing`.
nonisolated enum PickyMeetingSource: String, Codable, Equatable, Sendable {
    case recorded, imported, planned, virtual
}

/// The meeting a message to the main agent asks about (`agentd/src/protocol-meeting-reference.ts`). The context packet
/// carries it so the agent reads the meeting with `picky meeting-show`, and the main agent's message keeps it so the
/// conversation draws the meeting under the bubble instead of in front of the user's words.
nonisolated struct PickyMeetingReference: Codable, Equatable, Sendable {
    /// The Host's limit (`agentd/src/protocol-meeting-reference.ts`).
    static let maxTitleLength = 200

    let id: String
    let title: String

    init(id: String, title: String) {
        self.id = id
        self.title = String(title.prefix(Self.maxTitleLength))
    }
}

/// The transcriber is a plain string on the wire: `apple` (on-device) or `groq:<model>`. A transcript run also names `file`
/// when the user imported the transcript as text (txt, md, srt, vtt): nobody transcribed it.
nonisolated enum PickyMeetingTranscriber {
    static let apple = "apple"
    static let file = "file"
    /// The run of a virtual meeting: the user's words as the app heard them while talking, the persona's as the model wrote them.
    static let virtual = "virtual"
    static let groqTurbo = "groq:whisper-large-v3-turbo"
    static let groqAccurate = "groq:whisper-large-v3"

    static func isGroq(_ transcriber: String) -> Bool { transcriber.hasPrefix("groq:") }
}

nonisolated struct PickyMeetingAttendee: Codable, Equatable, Hashable, Sendable {
    let name: String
    let email: String?
    /// The user, as the calendar marks them on their own events (`self`). The Hub shows them as 나.
    let isSelf: Bool

    init(name: String, email: String? = nil, isSelf: Bool = false) {
        self.name = name
        self.email = email
        self.isSelf = isSelf
    }

    private enum CodingKeys: String, CodingKey {
        case name, email
        case isSelf = "self"
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        name = try container.decode(String.self, forKey: .name)
        email = try container.decodeIfPresent(String.self, forKey: .email)
        isSelf = try container.decodeIfPresent(Bool.self, forKey: .isSelf) ?? false
    }

    /// `self` only when true, the way the Host writes it.
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(name, forKey: .name)
        try container.encodeIfPresent(email, forKey: .email)
        if isSelf { try container.encode(true, forKey: .isSelf) }
    }
}

nonisolated enum PickyMeetingCalendarEventOrigin: String, Codable, Equatable, Sendable {
    case manual, screen, google
}

/// The event a meeting belongs to: Picky's own record. `origin` says where the values came from; `ref` links an external event
/// (`google:<eventId>`) when there is one.
nonisolated struct PickyMeetingCalendarEvent: Codable, Equatable, Sendable {
    let title: String
    let start: Date
    let end: Date?
    let attendees: [PickyMeetingAttendee]
    let origin: PickyMeetingCalendarEventOrigin
    let ref: String?
    /// The calendar event's place, when it has one. Absent from older Hosts.
    let location: String?
    /// The recurring event this one is an occurrence of (`google:<recurringEventId>`). Nil for an event that happens once.
    let seriesRef: String?

    init(title: String, start: Date, end: Date? = nil, attendees: [PickyMeetingAttendee] = [], origin: PickyMeetingCalendarEventOrigin = .manual, ref: String? = nil, location: String? = nil, seriesRef: String? = nil) {
        self.title = title
        self.start = start
        self.end = end
        self.attendees = attendees
        self.origin = origin
        self.ref = ref
        self.location = location
        self.seriesRef = seriesRef
    }

    private enum CodingKeys: String, CodingKey { case title, start, end, attendees, origin, ref, location, seriesRef }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        title = try container.decode(String.self, forKey: .title)
        start = try container.decode(Date.self, forKey: .start)
        end = try container.decodeIfPresent(Date.self, forKey: .end)
        // The Host's schema defaults a missing list to empty.
        attendees = try container.decodeIfPresent([PickyMeetingAttendee].self, forKey: .attendees) ?? []
        origin = try container.decode(PickyMeetingCalendarEventOrigin.self, forKey: .origin)
        ref = try container.decodeIfPresent(String.self, forKey: .ref)
        location = try container.decodeIfPresent(String.self, forKey: .location)
        seriesRef = try container.decodeIfPresent(String.self, forKey: .seriesRef)
    }
}

nonisolated enum PickyMeetingAudioRole: String, Codable, Equatable, Sendable {
    case system, mic, original
}

nonisolated struct PickyMeetingAudioFile: Codable, Equatable, Sendable {
    let role: PickyMeetingAudioRole
    /// Absolute path inside the meeting's folder.
    let path: String
    let bytes: Int
    let durationMs: Int?

    init(role: PickyMeetingAudioRole, path: String, bytes: Int, durationMs: Int? = nil) {
        self.role = role
        self.path = path
        self.bytes = bytes
        self.durationMs = durationMs
    }
}

nonisolated enum PickyMeetingWaitReason: String, Codable, Equatable, Sendable {
    case needsApp, groqBudget
}

/// Why a meeting is waiting: the app is not connected, or Groq's share is used up until `resumeAt`.
nonisolated struct PickyMeetingWait: Codable, Equatable, Sendable {
    let reason: PickyMeetingWaitReason
    let resumeAt: Date?

    init(reason: PickyMeetingWaitReason, resumeAt: Date? = nil) {
        self.reason = reason
        self.resumeAt = resumeAt
    }
}

/// Who said they would do an action: the user, someone else (named in `ownerName` when the notes know it), or nobody certain.
nonisolated enum PickyMeetingActionOwner: String, Codable, Equatable, Sendable {
    case me, other, unknown

    /// A value a later Host adds reads as not known instead of failing the whole meeting.
    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }
}

/// `open`: not handed off. `handing`: the Host claimed it and is creating its Pickle. `running`: a Pickle works on it.
/// `done`: finished (by the Pickle or marked by the user).
nonisolated enum PickyMeetingActionStatus: String, Codable, Equatable, Sendable {
    case open, handing, running, done
}

nonisolated struct PickyMeetingAction: Codable, Equatable, Identifiable, Sendable {
    let meetingId: String
    /// 1-based, stable for the meeting; numbers are never reused.
    let number: Int
    let title: String
    let owner: PickyMeetingActionOwner
    /// The other person's name, only with `owner == .other`.
    let ownerName: String?
    let status: PickyMeetingActionStatus
    /// Where in the recording the promise was made, and the words. Absent for an action the user added without one.
    let evidenceMs: Int?
    let quote: String?
    let pickleSessionId: String?
    /// Why the action went back to `open`: creation failed, or its Pickle was deleted.
    let reason: String?
    let updatedAt: Date

    var id: String { "\(meetingId)#\(number)" }

    init(
        meetingId: String,
        number: Int,
        title: String,
        owner: PickyMeetingActionOwner,
        ownerName: String? = nil,
        status: PickyMeetingActionStatus,
        evidenceMs: Int? = nil,
        quote: String? = nil,
        pickleSessionId: String? = nil,
        reason: String? = nil,
        updatedAt: Date
    ) {
        self.meetingId = meetingId
        self.number = number
        self.title = title
        self.owner = owner
        self.ownerName = ownerName
        self.status = status
        self.evidenceMs = evidenceMs
        self.quote = quote
        self.pickleSessionId = pickleSessionId
        self.reason = reason
        self.updatedAt = updatedAt
    }
}

nonisolated struct PickyMeetingActionCounts: Codable, Equatable, Sendable {
    let total: Int
    let open: Int
    let handing: Int
    let running: Int
    let done: Int

    init(total: Int = 0, open: Int = 0, handing: Int = 0, running: Int = 0, done: Int = 0) {
        self.total = total
        self.open = open
        self.handing = handing
        self.running = running
        self.done = done
    }
}

/// A planned meeting's briefing that is being written now (by the clock or `picky meeting-brief`).
nonisolated struct PickyMeetingBriefingWriting: Codable, Equatable, Sendable {
    let since: Date
}

/// The last briefing run of a planned meeting failed, and why; kept until the next run starts or the meeting is no longer planned.
nonisolated struct PickyMeetingBriefingFailure: Codable, Equatable, Sendable {
    let at: Date
    let reason: String
}

/// One meeting as lists show it.
nonisolated struct PickyMeetingSummary: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let source: PickyMeetingSource
    let status: PickyMeetingStatus
    /// Recorded: when capture started and ended. Imported: the file's recording time if known. Planned: unset.
    let startedAt: Date?
    let endedAt: Date?
    let durationMs: Int?
    let event: PickyMeetingCalendarEvent?
    /// Who was in the meeting: the list the user set, else the linked event's. Absent from older Hosts; read `people`.
    let attendees: [PickyMeetingAttendee]?
    /// Where the meeting is held: the place the user wrote, else the linked event's. Absent: no place (and from older Hosts).
    let location: String?
    /// How many voices the next transcription's diarizer is told to find. Absent: it counts them itself (and from older Hosts).
    let speakerCount: Int?
    /// `speakerCount` is the number of attendees, not a number the user chose.
    let speakerCountFromAttendees: Bool?
    /// The capture stopped without a clean finish (the app quit or crashed); the audio up to then was kept.
    let interrupted: Bool
    let wait: PickyMeetingWait?
    let failure: String?
    /// The transcript run the meeting shows.
    let visibleRunId: String?
    let transcriber: String?
    /// Imported as a text transcript: there is no audio, so there is nothing to play or transcribe again.
    let textOnly: Bool?
    let actionCounts: PickyMeetingActionCounts
    /// Notes were written and the user has not opened them in the app yet. Absent from older Hosts.
    let notesUnread: Bool?
    /// Notes were written for this meeting before, from any transcript: a summary that runs now writes them again. Absent from older Hosts.
    let hasNotes: Bool?
    /// A planned meeting records on its own when it starts (the briefing's "시작하면 바로 기록하기"). Absent from older Hosts.
    let autoRecord: Bool?
    /// The briefing post (scheduled or arrived) for a planned meeting.
    let briefingItemId: String?
    /// The briefing is being written now, since this time; `briefingItemId` changes when it posts. Absent from older Hosts.
    let briefingWriting: PickyMeetingBriefingWriting?
    /// The last briefing run failed (no newer one started). Absent from older Hosts.
    let briefingFailure: PickyMeetingBriefingFailure?
    /// While recording: promises the live transcript suggests so far, newest last. Absent from older Hosts.
    let liveCandidates: [PickyMeetingLiveCandidate]?
    /// Only on a virtual meeting: who the user talks with and how.
    let virtual: PickyMeetingVirtual?
    let bytes: Int
    let createdAt: Date
    let updatedAt: Date

    init(
        id: String,
        title: String,
        source: PickyMeetingSource,
        status: PickyMeetingStatus,
        startedAt: Date? = nil,
        endedAt: Date? = nil,
        durationMs: Int? = nil,
        event: PickyMeetingCalendarEvent? = nil,
        attendees: [PickyMeetingAttendee]? = nil,
        location: String? = nil,
        speakerCount: Int? = nil,
        speakerCountFromAttendees: Bool? = nil,
        interrupted: Bool = false,
        wait: PickyMeetingWait? = nil,
        failure: String? = nil,
        visibleRunId: String? = nil,
        transcriber: String? = nil,
        textOnly: Bool? = nil,
        actionCounts: PickyMeetingActionCounts = PickyMeetingActionCounts(),
        notesUnread: Bool? = nil,
        hasNotes: Bool? = nil,
        autoRecord: Bool? = nil,
        briefingItemId: String? = nil,
        briefingWriting: PickyMeetingBriefingWriting? = nil,
        briefingFailure: PickyMeetingBriefingFailure? = nil,
        liveCandidates: [PickyMeetingLiveCandidate]? = nil,
        virtual: PickyMeetingVirtual? = nil,
        bytes: Int = 0,
        createdAt: Date,
        updatedAt: Date? = nil
    ) {
        self.id = id
        self.title = title
        self.source = source
        self.status = status
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.durationMs = durationMs
        self.event = event
        self.attendees = attendees
        self.location = location
        self.speakerCount = speakerCount
        self.speakerCountFromAttendees = speakerCountFromAttendees
        self.interrupted = interrupted
        self.wait = wait
        self.failure = failure
        self.visibleRunId = visibleRunId
        self.transcriber = transcriber
        self.textOnly = textOnly
        self.actionCounts = actionCounts
        self.notesUnread = notesUnread
        self.hasNotes = hasNotes
        self.autoRecord = autoRecord
        self.briefingItemId = briefingItemId
        self.briefingWriting = briefingWriting
        self.briefingFailure = briefingFailure
        self.liveCandidates = liveCandidates
        self.virtual = virtual
        self.bytes = bytes
        self.createdAt = createdAt
        self.updatedAt = updatedAt ?? createdAt
    }

    /// A transcript imported as text: no audio to play, and nothing to transcribe again.
    var isTextOnly: Bool { textOnly == true }

    /// Who was in the meeting. An older Host sends no list of the meeting's own, so the event's stands in.
    var people: [PickyMeetingAttendee] { attendees ?? event?.attendees ?? [] }

    var recordsAutomatically: Bool { autoRecord == true }

    /// Finished notes the user has not opened: the Hub marks the meeting and the menu bar counts it with new mail.
    var hasUnreadNotes: Bool { status == .ready && notesUnread == true }
}

/// A promise the live transcript suggests, `atMs` into the recording. The Host keeps at most 20 and clears them once the notes exist.
nonisolated struct PickyMeetingLiveCandidate: Codable, Equatable, Hashable, Sendable {
    let atMs: Int
    let title: String

    init(atMs: Int, title: String) {
        self.atMs = atMs
        self.title = title
    }
}

nonisolated struct PickyMeetingNotes: Codable, Equatable, Sendable {
    /// Markdown: a short summary, then what was decided.
    let summary: String
    let decisions: [String]
    /// Markdown, only for a virtual meeting: how the user did, as the persona's feedback instructions ask.
    let feedback: String?
    let runId: String
    let createdAt: Date

    init(summary: String, decisions: [String], feedback: String? = nil, runId: String, createdAt: Date) {
        self.summary = summary
        self.decisions = decisions
        self.feedback = feedback
        self.runId = runId
        self.createdAt = createdAt
    }
}

nonisolated enum PickyMeetingRunState: String, Codable, Equatable, Sendable {
    case queued, running, done, failed
}

nonisolated struct PickyMeetingTranscriptRun: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let meetingId: String
    let transcriber: String
    let state: PickyMeetingRunState
    let createdAt: Date
    let finishedAt: Date?
    /// Audio seconds sent to a remote transcriber (Groq usage).
    let sentSeconds: Double?
    let error: String?
    /// Who the run's diarized voices are, as the user named them. Empty when none (and from older Hosts).
    let voiceNames: [PickyMeetingVoiceName]

    init(id: String, meetingId: String, transcriber: String, state: PickyMeetingRunState, createdAt: Date, finishedAt: Date? = nil, sentSeconds: Double? = nil, error: String? = nil, voiceNames: [PickyMeetingVoiceName] = []) {
        self.id = id
        self.meetingId = meetingId
        self.transcriber = transcriber
        self.state = state
        self.createdAt = createdAt
        self.finishedAt = finishedAt
        self.sentSeconds = sentSeconds
        self.error = error
        self.voiceNames = voiceNames
    }

    private enum CodingKeys: String, CodingKey { case id, meetingId, transcriber, state, createdAt, finishedAt, sentSeconds, error, voiceNames }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        meetingId = try container.decode(String.self, forKey: .meetingId)
        transcriber = try container.decode(String.self, forKey: .transcriber)
        state = try container.decode(PickyMeetingRunState.self, forKey: .state)
        createdAt = try container.decode(Date.self, forKey: .createdAt)
        finishedAt = try container.decodeIfPresent(Date.self, forKey: .finishedAt)
        sentSeconds = try container.decodeIfPresent(Double.self, forKey: .sentSeconds)
        error = try container.decodeIfPresent(String.self, forKey: .error)
        voiceNames = try container.decodeIfPresent([PickyMeetingVoiceName].self, forKey: .voiceNames) ?? []
    }

    /// The name the user gave `voice`, if any.
    func voiceName(_ voice: Int) -> PickyMeetingVoiceName? { voiceNames.first { $0.voice == voice } }
}

/// Who a diarized voice of a run is (`setMeetingVoiceName`): the user, or a name.
nonisolated struct PickyMeetingVoiceName: Codable, Equatable, Hashable, Sendable {
    let voice: Int
    let name: String?
    let me: Bool?

    init(voice: Int, name: String? = nil, me: Bool? = nil) {
        self.voice = voice
        self.name = name
        self.me = me
    }

    var isMe: Bool { me == true }
}

nonisolated enum PickyMeetingSpeaker: String, Codable, Equatable, Sendable {
    case me, them
}

nonisolated struct PickyMeetingSegment: Codable, Equatable, Sendable {
    let startMs: Int
    let endMs: Int
    /// From which recorded track was louder; absent for an imported single file.
    let speaker: PickyMeetingSpeaker?
    /// The diarized voice, numbered 1, 2, ... in the order first heard in the run; the same number is the same person. Absent without
    /// diarization, and for the user's own voice once it is told apart (then `speaker` is `me`).
    let voice: Int?
    let text: String
    /// Whisper's no-speech probability was high: maybe a hallucination.
    let suspect: Bool?

    init(startMs: Int, endMs: Int, speaker: PickyMeetingSpeaker? = nil, voice: Int? = nil, text: String, suspect: Bool? = nil) {
        self.startMs = startMs
        self.endMs = endMs
        self.speaker = speaker
        self.voice = voice
        self.text = text
        self.suspect = suspect
    }
}

/// One material of a meeting (자료, `agentd/src/domain/meeting-material.ts`): a link Picky read and boiled down to a short text, or
/// a text the user wrote. The briefing before the meeting and the notes after it read `text`; the document itself is never kept.
/// Nothing here names a kind of source: the row is named from the link's host (`PickyHubMeetingMaterialsPresentation`).
nonisolated struct PickyMeetingMaterial: Decodable, Equatable, Identifiable, Sendable {
    /// `memo`, `context`: a link the user wrote there, which leaves when the link is deleted there. `briefing`: a document the
    /// briefing's Task opened by itself. `added`: the user added it to the materials.
    enum Origin: String, Decodable, Sendable { case memo, context, briefing, added }
    enum State: String, Decodable, Sendable { case reading, read, failed }
    enum TextAuthor: String, Decodable, Sendable { case picky, user }
    /// Why a link could not be read. A reason this build does not know reads as `failed`.
    enum Failure: String, Decodable, Sendable {
        case noTool, noAccess, notFound, timedOut, failed

        init(from decoder: Decoder) throws {
            self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .failed
        }
    }

    let id: String
    let origin: Origin
    /// Nil for a text that belongs to no link.
    let url: String?
    let title: String
    let state: State
    let text: String?
    /// Who wrote `text`: Picky boiled the document down, or the user wrote it (also for a link whose content they pasted).
    let textBy: TextAuthor?
    let failure: Failure?
    let readAt: Date?

    init(
        id: String, origin: Origin, url: String? = nil, title: String, state: State, text: String? = nil, textBy: TextAuthor? = nil,
        failure: Failure? = nil, readAt: Date? = nil
    ) {
        self.id = id
        self.origin = origin
        self.url = url
        self.title = title
        self.state = state
        self.text = text
        self.textBy = textBy
        self.failure = failure
        self.readAt = readAt
    }
}

/// A meeting in full, which only `getMeeting` and the commands that change one return. The summary fields are flat on the wire.
nonisolated struct PickyMeetingDetail: Decodable, Equatable, Identifiable, Sendable {
    let summary: PickyMeetingSummary
    let audio: [PickyMeetingAudioFile]
    let folder: String
    let notes: PickyMeetingNotes?
    let actions: [PickyMeetingAction]
    let runs: [PickyMeetingTranscriptRun]
    /// What the user wrote about the meeting, as Markdown: before it, during it (the card adds a `- mm:ss` line for each memo), or after.
    /// The summary reads it. Nil when there is none.
    let memo: String?
    /// What the user told about the meeting for its transcript and notes (`setMeetingContext`). Absent from older Hosts.
    let context: String?
    /// The meeting's materials, oldest first. Empty from a Host that has none.
    let materials: [PickyMeetingMaterial]
    /// Only on a virtual meeting: the persona as the meeting has it.
    let persona: PickyMeetingVirtualPersona?

    var id: String { summary.id }

    private enum CodingKeys: String, CodingKey { case audio, folder, notes, actions, runs, memo, context, materials, persona }

    init(
        summary: PickyMeetingSummary, audio: [PickyMeetingAudioFile] = [], folder: String = "", notes: PickyMeetingNotes? = nil,
        actions: [PickyMeetingAction] = [], runs: [PickyMeetingTranscriptRun] = [], memo: String? = nil, context: String? = nil,
        materials: [PickyMeetingMaterial] = [], persona: PickyMeetingVirtualPersona? = nil
    ) {
        self.persona = persona
        self.summary = summary
        self.audio = audio
        self.folder = folder
        self.notes = notes
        self.actions = actions
        self.runs = runs
        self.memo = memo
        self.context = context
        self.materials = materials
    }

    init(from decoder: Decoder) throws {
        summary = try PickyMeetingSummary(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        audio = try container.decode([PickyMeetingAudioFile].self, forKey: .audio)
        folder = try container.decode(String.self, forKey: .folder)
        notes = try container.decodeIfPresent(PickyMeetingNotes.self, forKey: .notes)
        actions = try container.decode([PickyMeetingAction].self, forKey: .actions)
        runs = try container.decode([PickyMeetingTranscriptRun].self, forKey: .runs)
        memo = try container.decodeIfPresent(String.self, forKey: .memo)
        context = try container.decodeIfPresent(String.self, forKey: .context)
        materials = try container.decodeIfPresent([PickyMeetingMaterial].self, forKey: .materials) ?? []
        persona = try container.decodeIfPresent(PickyMeetingVirtualPersona.self, forKey: .persona)
    }
}

nonisolated struct PickyMeetingSearchHit: Decodable, Equatable, Identifiable, Sendable {
    let meetingId: String
    let meetingTitle: String
    let runId: String
    let segment: PickyMeetingSegment

    var id: String { "\(meetingId)/\(runId)/\(segment.startMs)" }
}

/// Settings the Host keeps for meetings.
nonisolated struct PickyMeetingSettings: Codable, Equatable, Sendable {
    /// Final transcription. The live view during recording is always Apple.
    let transcriber: String
    /// Read upcoming events from the connected Google Calendar into planned meetings.
    let calendarSync: Bool
    /// Write a briefing post before planned meetings that have attendees.
    let briefings: Bool
    /// Write each briefing by itself. Off (the Host's default): the dock offers it and nothing is written until the user asks.
    let briefingAuto: Bool
    /// How long before the start the briefing arrives (or is offered), and the upcoming row shows.
    let briefingLeadMinutes: Int
    /// What the user wants every briefing to look into or look like, in their own words. Empty when they wrote nothing. With it,
    /// every briefing is gathered by a Task in the primary, as one for a meeting with a memo or context is.
    let briefingInstructions: String
    /// The app asks "기록할까요?" when a call app starts using the microphone. Kept by the Host, acted on by the app.
    let detectCalls: Bool
    /// While recording, look for promises in the live transcript about every two minutes.
    let liveCandidates: Bool

    static let defaultBriefingLeadMinutes = 10
    /// The Host's limit (`MEETING_BRIEFING_INSTRUCTIONS_MAX_CHARS`); a longer text is refused there.
    static let briefingInstructionsMaxLength = 2000

    init(
        transcriber: String,
        calendarSync: Bool = true,
        briefings: Bool = true,
        briefingAuto: Bool = false,
        briefingLeadMinutes: Int = PickyMeetingSettings.defaultBriefingLeadMinutes,
        briefingInstructions: String = "",
        detectCalls: Bool = true,
        liveCandidates: Bool = true
    ) {
        self.transcriber = transcriber
        self.calendarSync = calendarSync
        self.briefings = briefings
        self.briefingAuto = briefingAuto
        self.briefingLeadMinutes = briefingLeadMinutes
        self.briefingInstructions = briefingInstructions
        self.detectCalls = detectCalls
        self.liveCandidates = liveCandidates
    }

    private enum CodingKeys: String, CodingKey { case transcriber, calendarSync, briefings, briefingAuto, briefingLeadMinutes, briefingInstructions, detectCalls, liveCandidates }

    /// A Host from before step 2 sends only the transcriber; the rest read as the Host's defaults.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        transcriber = try container.decode(String.self, forKey: .transcriber)
        calendarSync = try container.decodeIfPresent(Bool.self, forKey: .calendarSync) ?? true
        briefings = try container.decodeIfPresent(Bool.self, forKey: .briefings) ?? true
        // A Host from before 2026-11-20 writes every briefing by itself and sends no value.
        briefingAuto = try container.decodeIfPresent(Bool.self, forKey: .briefingAuto) ?? true
        briefingLeadMinutes = try container.decodeIfPresent(Int.self, forKey: .briefingLeadMinutes) ?? Self.defaultBriefingLeadMinutes
        // Absent from a Host that has no briefing instructions yet.
        briefingInstructions = try container.decodeIfPresent(String.self, forKey: .briefingInstructions) ?? ""
        detectCalls = try container.decodeIfPresent(Bool.self, forKey: .detectCalls) ?? true
        liveCandidates = try container.decodeIfPresent(Bool.self, forKey: .liveCandidates) ?? true
    }
}

/// The settings a change names; nil leaves a value alone. One `setMeetingSettings` carries any of them.
nonisolated struct PickyMeetingSettingsChange: Equatable, Sendable {
    var transcriber: String?
    var calendarSync: Bool?
    var briefings: Bool?
    var briefingAuto: Bool?
    var briefingLeadMinutes: Int?
    /// Replaces the standing briefing instructions; an empty text clears them.
    var briefingInstructions: String?
    var detectCalls: Bool?
    var liveCandidates: Bool?

    init(
        transcriber: String? = nil, calendarSync: Bool? = nil, briefings: Bool? = nil, briefingAuto: Bool? = nil, briefingLeadMinutes: Int? = nil,
        briefingInstructions: String? = nil, detectCalls: Bool? = nil, liveCandidates: Bool? = nil
    ) {
        self.transcriber = transcriber
        self.calendarSync = calendarSync
        self.briefings = briefings
        self.briefingAuto = briefingAuto
        self.briefingLeadMinutes = briefingLeadMinutes
        self.briefingInstructions = briefingInstructions
        self.detectCalls = detectCalls
        self.liveCandidates = liveCandidates
    }

    /// `settings` with this change applied.
    func applied(to settings: PickyMeetingSettings) -> PickyMeetingSettings {
        PickyMeetingSettings(
            transcriber: transcriber ?? settings.transcriber,
            calendarSync: calendarSync ?? settings.calendarSync,
            briefings: briefings ?? settings.briefings,
            briefingAuto: briefingAuto ?? settings.briefingAuto,
            briefingLeadMinutes: briefingLeadMinutes ?? settings.briefingLeadMinutes,
            briefingInstructions: briefingInstructions ?? settings.briefingInstructions,
            detectCalls: detectCalls ?? settings.detectCalls,
            liveCandidates: liveCandidates ?? settings.liveCandidates
        )
    }
}

// MARK: - Events

/// Every meeting without transcripts. Recording first, then newest first.
nonisolated struct PickyMeetingsSnapshot: Decodable, Equatable, Sendable {
    let revision: Int
    let meetings: [PickyMeetingSummary]
    let settings: PickyMeetingSettings
    /// The personas a virtual meeting can be started with, oldest first. Empty from older Hosts.
    let personas: [PickyMeetingPersona]

    init(revision: Int, meetings: [PickyMeetingSummary], settings: PickyMeetingSettings, personas: [PickyMeetingPersona] = []) {
        self.revision = revision
        self.meetings = meetings
        self.settings = settings
        self.personas = personas
    }

    private enum CodingKeys: String, CodingKey { case revision, meetings, settings, personas }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        revision = try container.decode(Int.self, forKey: .revision)
        meetings = try container.decode([PickyMeetingSummary].self, forKey: .meetings)
        settings = try container.decode(PickyMeetingSettings.self, forKey: .settings)
        personas = try container.decodeIfPresent([PickyMeetingPersona].self, forKey: .personas) ?? []
    }
}

/// A Pickle `handOffMeetingActions` started, for the action numbers it covers.
nonisolated struct PickyMeetingHandedOffPickle: Decodable, Equatable, Sendable {
    let numbers: [Int]
    let sessionId: String
}

/// The answer to one command, sent to the client that asked and followed by its `ack`.
nonisolated struct PickyMeetingCommandResult: Decodable, Equatable, Sendable {
    let commandId: String
    let meeting: PickyMeetingDetail?
    let meetings: [PickyMeetingSummary]?
    let segments: [PickyMeetingSegment]?
    let hits: [PickyMeetingSearchHit]?
    let actions: [PickyMeetingAction]?
    let settings: PickyMeetingSettings?
    let pickles: [PickyMeetingHandedOffPickle]?
    /// `importMeeting`: the same file was imported before; `meeting` is that one.
    let duplicate: Bool?
    /// `listCalendarEvents`: the calendar's events in the range.
    let calendarEvents: PickyCalendarListing?
    /// `listMeetingPersonas`, `saveMeetingPersona`, `deleteMeetingPersona`, `seedMeetingPersonas`: every persona, in the list's order.
    let personas: [PickyMeetingPersona]?

    init(
        commandId: String,
        meeting: PickyMeetingDetail? = nil,
        meetings: [PickyMeetingSummary]? = nil,
        segments: [PickyMeetingSegment]? = nil,
        hits: [PickyMeetingSearchHit]? = nil,
        actions: [PickyMeetingAction]? = nil,
        settings: PickyMeetingSettings? = nil,
        pickles: [PickyMeetingHandedOffPickle]? = nil,
        duplicate: Bool? = nil,
        calendarEvents: PickyCalendarListing? = nil,
        personas: [PickyMeetingPersona]? = nil
    ) {
        self.personas = personas
        self.commandId = commandId
        self.meeting = meeting
        self.meetings = meetings
        self.segments = segments
        self.hits = hits
        self.actions = actions
        self.settings = settings
        self.pickles = pickles
        self.duplicate = duplicate
        self.calendarEvents = calendarEvents
    }
}

/// One event of the connected Google calendar, meeting or not, as `listCalendarEvents` answers it. Nothing about it is stored; a planned
/// meeting made from it carries its `ref`.
nonisolated struct PickyCalendarEvent: Decodable, Equatable, Hashable, Sendable, Identifiable {
    nonisolated struct Attendee: Decodable, Equatable, Hashable, Sendable {
        let name: String
        let email: String?
        let isSelf: Bool
        let response: String?

        init(name: String, email: String? = nil, isSelf: Bool = false, response: String? = nil) {
            self.name = name
            self.email = email
            self.isSelf = isSelf
            self.response = response
        }

        private enum CodingKeys: String, CodingKey { case name, email, isSelf = "self", response }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            name = try container.decode(String.self, forKey: .name)
            email = try container.decodeIfPresent(String.self, forKey: .email)
            isSelf = try container.decodeIfPresent(Bool.self, forKey: .isSelf) ?? false
            response = try container.decodeIfPresent(String.self, forKey: .response)
        }
    }

    nonisolated enum Status: String, Decodable, Equatable, Hashable, Sendable { case confirmed, tentative, cancelled }

    /// `google:<eventId>`.
    let ref: String
    let title: String
    let start: Date
    let end: Date?
    let allDay: Bool
    let status: Status
    let attendees: [Attendee]
    let organizer: String?
    let description: String?
    let location: String?
    let conferenceUrl: String?
    /// The recurring event this one is an occurrence of (`google:<recurringEventId>`). Nil for an event that happens once.
    let seriesRef: String?
    /// The user took this recurring event out of meeting mode: no meeting is planned for its occurrences.
    let seriesExcluded: Bool?

    var id: String { ref }
    /// Everyone but the user.
    var guests: [Attendee] { attendees.filter { !$0.isSelf } }

    init(ref: String, title: String, start: Date, end: Date? = nil, allDay: Bool = false, status: Status = .confirmed, attendees: [Attendee] = [],
         organizer: String? = nil, description: String? = nil, location: String? = nil, conferenceUrl: String? = nil,
         seriesRef: String? = nil, seriesExcluded: Bool? = nil) {
        self.ref = ref
        self.title = title
        self.start = start
        self.end = end
        self.allDay = allDay
        self.status = status
        self.attendees = attendees
        self.organizer = organizer
        self.description = description
        self.location = location
        self.conferenceUrl = conferenceUrl
        self.seriesRef = seriesRef
        self.seriesExcluded = seriesExcluded
    }

    /// The meeting event `planMeeting` and `startMeetingRecording` take for it: its time and attendees, the user marked, linked by
    /// `ref`. The wire needs a title, so an untitled event takes `untitled`.
    func meetingEvent(untitled: String) -> PickyMeetingCalendarEvent {
        PickyMeetingCalendarEvent(
            title: title.isEmpty ? untitled : String(title.prefix(300)), start: start, end: end,
            attendees: attendees.prefix(100).map { PickyMeetingAttendee(name: $0.name, email: $0.email, isSelf: $0.isSelf) }, origin: .google, ref: ref,
            location: location.flatMap { $0.isEmpty ? nil : String($0.prefix(500)) }, seriesRef: seriesRef
        )
    }
}

/// `listCalendarEvents`'s answer. `notConnected`: no Google calendar is connected, so `events` is empty.
nonisolated struct PickyCalendarListing: Decodable, Equatable, Sendable {
    nonisolated enum State: String, Decodable, Equatable, Sendable { case listed, notConnected }
    let state: State
    let events: [PickyCalendarEvent]
}

nonisolated enum PickyMeetingCaptureAction: String, Decodable, Equatable, Sendable {
    case start, pause, resume, stop
}

/// Host to worker: start, pause, resume, or stop capture. `folder` is the meeting's folder; the app writes under `folder/recording/`.
nonisolated struct PickyMeetingCaptureRequest: Decodable, Equatable, Sendable {
    let meetingId: String
    let generation: Int
    let action: PickyMeetingCaptureAction
    let folder: String
    let title: String
    /// The meeting is a virtual one: run its conversation instead of capturing the system's sound. Sent with every action.
    let conversation: PickyMeetingConversationRequest?

    init(meetingId: String, generation: Int, action: PickyMeetingCaptureAction, folder: String, title: String, conversation: PickyMeetingConversationRequest? = nil) {
        self.meetingId = meetingId
        self.generation = generation
        self.action = action
        self.folder = folder
        self.title = title
        self.conversation = conversation
    }
}

nonisolated enum PickyMeetingTranscriptionRemainder: String, Decodable, Equatable, Sendable {
    /// Keep the part of this run Groq already finished and transcribe the rest with Apple.
    case apple
}

/// Host to worker: transcribe these files with this transcriber and answer with `submitMeetingTranscript` or `failMeetingTranscript`.
nonisolated struct PickyMeetingTranscriptionRequest: Decodable, Equatable, Sendable {
    let meetingId: String
    let generation: Int
    let runId: String
    let transcriber: String
    let audio: [PickyMeetingAudioFile]
    /// Attendee names and the meeting title, for Groq's prompt.
    let vocabulary: [String]
    /// Set when the user chose to finish a waiting Groq run now (`finishMeetingTranscriptWithApple`).
    let remainder: PickyMeetingTranscriptionRemainder?
    /// How many voices the diarizer is to find. Absent: it counts them itself.
    let speakerCount: Int?

    init(meetingId: String, generation: Int, runId: String, transcriber: String, audio: [PickyMeetingAudioFile], vocabulary: [String], remainder: PickyMeetingTranscriptionRemainder? = nil, speakerCount: Int? = nil) {
        self.meetingId = meetingId
        self.generation = generation
        self.runId = runId
        self.transcriber = transcriber
        self.audio = audio
        self.vocabulary = vocabulary
        self.remainder = remainder
        self.speakerCount = speakerCount
    }
}

/// One meeting the Host still has as `recording` or `paused`.
nonisolated struct PickyMeetingRecoveryItem: Decodable, Equatable, Sendable {
    let meetingId: String
    let generation: Int
    let folder: String
}

/// Host to worker, right after it registers: a worker that is not capturing these (it crashed or quit) recovers their ADTS tracks
/// and reports `finished` with `interrupted: true`.
nonisolated struct PickyMeetingRecoveryRequest: Decodable, Equatable, Sendable {
    let meetings: [PickyMeetingRecoveryItem]
}

/// Host to worker: stop transcribing and send nothing back for it. The meeting was deleted (no `runId`: every run of it), or a
/// newer run replaced the one named while it was still queued or running.
nonisolated struct PickyMeetingTranscriptionCancelRequest: Decodable, Equatable, Sendable {
    let meetingId: String
    let runId: String?

    init(meetingId: String, runId: String? = nil) {
        self.meetingId = meetingId
        self.runId = runId
    }
}

nonisolated enum PickyMeetingEvent: Equatable, Sendable {
    case snapshot(PickyMeetingsSnapshot)
    case commandResult(PickyMeetingCommandResult)
    case captureRequested(PickyMeetingCaptureRequest)
    case transcriptionRequested(PickyMeetingTranscriptionRequest)
    case transcriptionCancelled(PickyMeetingTranscriptionCancelRequest)
    case recoveryRequested(PickyMeetingRecoveryRequest)
    /// A sentence (or the end) of a virtual meeting's reply, for the worker's conversation engine.
    case replyChunk(PickyMeetingReplyChunk)
}

/// Decodes the meeting events of the wire (`PickyEvent` calls this for each of their type names).
nonisolated enum PickyMeetingEventDecoding {
    /// The meeting event named `type`, or nil when `type` is not one of the seven.
    static func decodeIfMeeting(type: String, from decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "meetingsSnapshot": return .meeting(.snapshot(try PickyMeetingsSnapshot(from: decoder)))
        case "meetingCommandResult": return .meeting(.commandResult(try PickyMeetingCommandResult(from: decoder)))
        case "meetingCaptureRequested": return .meeting(.captureRequested(try PickyMeetingCaptureRequest(from: decoder)))
        case "meetingTranscriptionRequested": return .meeting(.transcriptionRequested(try PickyMeetingTranscriptionRequest(from: decoder)))
        case "meetingTranscriptionCancelled": return .meeting(.transcriptionCancelled(try PickyMeetingTranscriptionCancelRequest(from: decoder)))
        case "meetingRecoveryRequested": return .meeting(.recoveryRequested(try PickyMeetingRecoveryRequest(from: decoder)))
        case "meetingReplyChunk": return .meeting(.replyChunk(try PickyMeetingReplyChunk(from: decoder)))
        default: return nil
        }
    }
}

// MARK: - Errors

/// The `code` of the `error` that answers a refused meeting command.
nonisolated enum PickyMeetingErrorCode: String, Equatable, Sendable {
    case meetingNotFound, meetingInvalid
    /// Another meeting is recording; send again with `switchRecording`.
    case meetingRecordingBusy
    /// The meeting is not in a state that allows this (for example deleting while recording).
    case meetingWrongState
    /// Recording needs the desktop app connected as the worker.
    case meetingNoWorker
    /// A turn that came from the phone may not start Mac capture.
    case meetingRemoteRefused
    /// An action was not `open` when handed off.
    case meetingActionBusy
    /// The memo changed elsewhere (not by an added line) while it was being edited.
    case meetingMemoChanged
    case meetingImportInvalid, meetingCallerRejected, meetingWriteFailed
    case meetingsUnavailable
    /// `startVirtualMeeting` or a persona command named a persona that is not in the list.
    case meetingPersonaNotFound
}

/// Why a meeting command did not produce a result: the Host refused it, the connection dropped, or nothing answered in time.
nonisolated enum PickyMeetingCommandError: Error, Equatable, Sendable {
    case refused(code: String, message: String)
    case notSent(String)
    case disconnected
    case timedOut
    /// The Host answered, but without the part of the result the command is for.
    case malformedResult

    /// The Host's code when it is one the app knows.
    var meetingCode: PickyMeetingErrorCode? {
        guard case .refused(let code, _) = self else { return nil }
        return PickyMeetingErrorCode(rawValue: code)
    }

    /// The Host asked for `switchRecording`: another meeting is recording.
    var isRecordingBusy: Bool { meetingCode == .meetingRecordingBusy }
}

// MARK: - Commands

/// The ids of the meeting commands the app sends. Their failures concern only meetings, so nothing else in the app reacts to the
/// `error` that answers one (a refused `getMeeting` must not end a main turn).
nonisolated enum PickyMeetingCommandID {
    private static let prefix = "meeting-cmd-"
    static func make() -> String { "\(prefix)\(UUID().uuidString)" }
    static func owns(_ commandID: String?) -> Bool { commandID?.hasPrefix(prefix) == true }
}

extension PickyCommandEnvelope {
    /// One meeting command; PickyMeetingVirtualProtocol.swift builds the virtual meeting ones with it too.
    static func meetingCommand(_ type: PickyCommandType, meetingId: String? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: type)
        command.meetingId = meetingId
        return command
    }

    // Reading.

    static func listMeetings(since: Date? = nil, upcoming: Bool? = nil, imported: Bool? = nil, limit: Int? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.listMeetings, id: id)
        command.since = since
        command.upcoming = upcoming
        command.imported = imported
        command.limit = limit
        return command
    }

    /// `meetingId` may be `latest`: the most recently started recorded or imported meeting.
    static func getMeeting(_ meetingId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.getMeeting, meetingId: meetingId, id: id)
    }

    static func getMeetingTranscript(_ meetingId: String, runId: String? = nil, fromMs: Int? = nil, toMs: Int? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.getMeetingTranscript, meetingId: meetingId, id: id)
        command.runId = runId
        command.fromMs = fromMs
        command.toMs = toMs
        return command
    }

    static func searchMeetings(_ query: String, meetingId: String? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.searchMeetings, meetingId: meetingId, id: id)
        command.query = .text(query)
        return command
    }

    // Recording.

    static func startMeetingRecording(meetingId: String? = nil, title: String? = nil, event: PickyMeetingCalendarEvent? = nil, switchRecording: Bool = false, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.startMeetingRecording, meetingId: meetingId, id: id)
        command.title = title
        command.event = event
        command.switchRecording = switchRecording ? true : nil
        return command
    }

    /// `reason: .silence`: a hands-free virtual meeting pauses itself after a long silence, and the meeting shows it.
    static func pauseMeetingRecording(_ meetingId: String? = nil, reason: PickyMeetingPauseReason? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.pauseMeetingRecording, meetingId: meetingId, id: id)
        command.reason = reason?.rawValue
        return command
    }

    static func resumeMeetingRecording(_ meetingId: String? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.resumeMeetingRecording, meetingId: meetingId, id: id)
    }

    static func stopMeetingRecording(_ meetingId: String? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.stopMeetingRecording, meetingId: meetingId, id: id)
    }

    // Importing.

    static func importMeeting(path: String, title: String? = nil, at: Date? = nil, event: PickyMeetingCalendarEvent? = nil, transcriber: String? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.importMeeting, id: id)
        command.path = path
        command.title = title
        command.at = at
        command.event = event
        command.transcriber = transcriber
        return command
    }

    // Events, planned meetings, and details.

    static func linkMeetingEvent(_ meetingId: String, event: PickyMeetingCalendarEvent, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.linkMeetingEvent, meetingId: meetingId, id: id)
        command.event = event
        return command
    }

    static func unlinkMeetingEvent(_ meetingId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.unlinkMeetingEvent, meetingId: meetingId, id: id)
    }

    static func planMeeting(event: PickyMeetingCalendarEvent, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.planMeeting, id: id)
        command.event = event
        return command
    }

    /// `startedAt` moves a recorded or imported meeting to when it really started; its length stays. `speakerCount` is how many voices
    /// the diarizer finds from the next transcription on, 0 to let it count. `location` is the meeting's own place, empty for none.
    static func editMeeting(_ meetingId: String, title: String? = nil, attendees: [PickyMeetingAttendee]? = nil, location: String? = nil, startedAt: Date? = nil, speakerCount: Int? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.editMeeting, meetingId: meetingId, id: id)
        command.title = title
        command.attendees = attendees
        command.location = location
        command.startedAt = startedAt
        command.speakerCount = speakerCount
        return command
    }

    // Transcripts and notes.

    static func retranscribeMeeting(_ meetingId: String, transcriber: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.retranscribeMeeting, meetingId: meetingId, id: id)
        command.transcriber = transcriber
        return command
    }

    static func useMeetingTranscript(_ meetingId: String, runId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.useMeetingTranscript, meetingId: meetingId, id: id)
        command.runId = runId
        return command
    }

    /// With `scheduledOnly`, only the summary a voice naming scheduled runs, now; with none scheduled, nothing runs.
    static func summarizeMeeting(_ meetingId: String, scheduledOnly: Bool = false, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.summarizeMeeting, meetingId: meetingId, id: id)
        if scheduledOnly { command.scheduledOnly = true }
        return command
    }

    /// The user opened the finished notes (the card or the Hub's meeting page).
    static func markMeetingNotesRead(_ meetingId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.markMeetingNotesRead, meetingId: meetingId, id: id)
    }

    /// Who `voice` of the run is: the user (`me`), a name, or, with neither, nobody known. The Host writes the notes again with it.
    static func setMeetingVoiceName(_ meetingId: String, runId: String?, voice: Int, name: String?, me: Bool, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.setMeetingVoiceName, meetingId: meetingId, id: id)
        command.runId = runId
        command.voice = voice
        if me { command.me = true } else { command.name = name ?? "" }
        return command
    }

    // Materials (자료): links Picky reads and texts the user writes, for the briefing and the notes.

    /// Adds a material. Content that is one link and nothing else is read by a Task (the answer comes at once, the material
    /// `reading`); any other text is kept as written, named by `title` or its first line.
    static func addMeetingMaterial(_ meetingId: String, content: String, title: String? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.addMeetingMaterial, meetingId: meetingId, id: id)
        command.content = content
        command.title = title
        return command
    }

    /// Removes a material the user added or the briefing found. The Host refuses one that is a link in the memo or the context.
    static func removeMeetingMaterial(_ meetingId: String, materialId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.removeMeetingMaterial, meetingId: meetingId, id: id)
        command.materialId = materialId
        return command
    }

    /// Reads a link material again, replacing what Picky kept of it.
    static func rereadMeetingMaterial(_ meetingId: String, materialId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.rereadMeetingMaterial, meetingId: meetingId, id: id)
        command.materialId = materialId
        return command
    }

    /// The user's own text for a material: the content of a link Picky could not read, or an edit of a text they wrote.
    static func setMeetingMaterialText(_ meetingId: String, materialId: String, text: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.setMeetingMaterialText, meetingId: meetingId, id: id)
        command.materialId = materialId
        command.text = text
        return command
    }

    /// What the user tells about the meeting for its transcript and notes; empty text clears it. It applies to the next summary or transcription.
    static func setMeetingContext(_ meetingId: String, text: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.setMeetingContext, meetingId: meetingId, id: id)
        command.text = text
        return command
    }

    /// One memo line added to the end of the meeting's memo: `- mm:ss text` while it records (the Host takes the elapsed time when
    /// `atMs` is nil), `- text` otherwise.
    static func addMeetingMemo(_ meetingId: String, text: String, atMs: Int? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.addMeetingMemo, meetingId: meetingId, id: id)
        command.text = text
        command.atMs = atMs
        return command
    }

    /// Replaces the meeting's memo (empty text clears it). `base` is the memo as the editor found it: lines the card added since then
    /// are kept at the end, and any other change refuses the save with `meetingMemoChanged`.
    static func setMeetingMemo(_ meetingId: String, text: String, base: String?, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.setMeetingMemo, meetingId: meetingId, id: id)
        command.text = text
        command.base = base
        return command
    }

    /// The Groq run waits for the next share: finish it now, keeping what Groq already did and doing the rest with Apple.
    static func finishMeetingTranscriptWithApple(_ meetingId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.finishMeetingTranscriptWithApple, meetingId: meetingId, id: id)
    }

    // Actions.

    static func listMeetingActions(_ meetingId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.listMeetingActions, meetingId: meetingId, id: id)
    }

    /// The Host keeps an action added this way as the user's own.
    static func addMeetingAction(_ meetingId: String, title: String, evidenceMs: Int? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.addMeetingAction, meetingId: meetingId, id: id)
        command.title = title
        command.evidenceMs = evidenceMs
        return command
    }

    static func setMeetingActionDone(_ meetingId: String, number: Int, done: Bool, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.setMeetingActionDone, meetingId: meetingId, id: id)
        command.number = number
        command.done = done
        return command
    }

    /// Takes the action out of the meeting's list for good; the Host keeps later summaries from writing it again.
    static func removeMeetingAction(_ meetingId: String, number: Int, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.removeMeetingAction, meetingId: meetingId, id: id)
        command.number = number
        return command
    }

    /// `each` makes one Pickle per action, `group` one Pickle for all.
    static func handOffMeetingActions(_ meetingId: String, numbers: [Int], mode: PickyMeetingHandOffMode, cwd: String? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.handOffMeetingActions, meetingId: meetingId, id: id)
        command.numbers = numbers
        command.mode = PickyCommandMode(mode)
        command.cwd = cwd
        return command
    }

    // Deleting.

    static func deleteMeeting(_ meetingId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.deleteMeeting, meetingId: meetingId, id: id)
    }

    /// Deletes the audio but keeps the transcripts, notes, and actions.
    static func deleteMeetingAudio(_ meetingId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.deleteMeetingAudio, meetingId: meetingId, id: id)
    }

    // Settings.

    static func getMeetingSettings(id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.getMeetingSettings, id: id)
    }

    static func setMeetingSettings(transcriber: String?, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        setMeetingSettings(PickyMeetingSettingsChange(transcriber: transcriber), id: id)
    }

    static func setMeetingSettings(_ change: PickyMeetingSettingsChange, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.setMeetingSettings, id: id)
        command.transcriber = change.transcriber
        command.calendarSync = change.calendarSync
        command.briefings = change.briefings
        command.briefingAuto = change.briefingAuto
        command.briefingLeadMinutes = change.briefingLeadMinutes
        command.briefingInstructions = change.briefingInstructions
        command.detectCalls = change.detectCalls
        command.liveCandidates = change.liveCandidates
        return command
    }

    // Step 2: planned meetings from the calendar, briefings, auto-record.

    /// Reads the calendar now instead of waiting for the next sync.
    static func syncMeetingCalendar(id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.syncMeetingCalendar, id: id)
    }

    /// The connected calendar's events between two times (at most 62 days), meeting or not, for the Hub calendar.
    static func listCalendarEvents(from: Date, to: Date, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.listCalendarEvents, id: id)
        command.from = from
        command.to = to
        return command
    }

    /// Writes (or rewrites) a planned meeting's briefing. Without `deliverAt` it arrives `briefingLeadMinutes` before the start.
    static func writeMeetingBriefing(_ meetingId: String, deliverAt: Date? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.writeMeetingBriefing, meetingId: meetingId, id: id)
        command.deliverAt = deliverAt.map { ISO8601DateFormatter().string(from: $0) }
        return command
    }

    /// Records a planned meeting on its own when it starts.
    static func setMeetingAutoRecord(_ meetingId: String, on: Bool, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.setMeetingAutoRecord, meetingId: meetingId, id: id)
        command.on = on
        return command
    }

    /// Takes a recurring event out of meeting mode (no planned meeting or briefing for its occurrences), or back in.
    static func setMeetingSeriesExcluded(_ seriesRef: String, excluded: Bool, title: String? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.setMeetingSeriesExcluded, id: id)
        command.seriesRef = seriesRef
        command.excluded = excluded
        command.title = title.map { String($0.prefix(300)) }
        return command
    }

    // Worker (the app). Each names the meeting's `generation`; the Host drops reports for an older one.

    static func reportMeetingCapture(
        _ meetingId: String,
        generation: Int,
        state: PickyMeetingCaptureState,
        files: [PickyMeetingAudioFile]? = nil,
        interrupted: Bool? = nil,
        startedAt: Date? = nil,
        endedAt: Date? = nil,
        error: String? = nil,
        id: String = PickyMeetingCommandID.make()
    ) -> PickyCommandEnvelope {
        var command = meetingCommand(.reportMeetingCapture, meetingId: meetingId, id: id)
        command.generation = generation
        command.state = state
        command.files = files
        command.interrupted = interrupted
        command.startedAt = startedAt
        command.endedAt = endedAt
        command.error = error
        return command
    }

    static func submitMeetingTranscript(
        _ meetingId: String,
        generation: Int,
        runId: String,
        durationMs: Int,
        sentSeconds: Double? = nil,
        segments: [PickyMeetingSegment],
        id: String = PickyMeetingCommandID.make()
    ) -> PickyCommandEnvelope {
        var command = meetingCommand(.submitMeetingTranscript, meetingId: meetingId, id: id)
        command.generation = generation
        command.runId = runId
        command.durationMs = durationMs
        command.sentSeconds = sentSeconds
        command.segments = segments
        return command
    }

    /// About every two minutes while recording (when `liveCandidates` is on): the final live lines since the last report.
    static func reportMeetingLiveText(_ meetingId: String, generation: Int, lines: [PickyMeetingLiveTextLine], id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.reportMeetingLiveText, meetingId: meetingId, id: id)
        command.generation = generation
        command.lines = .meetingLive(lines)
        return command
    }

    /// `retryAt`: Groq's share is used up; the Host shows `wait.groqBudget` and asks again at this time.
    static func failMeetingTranscript(_ meetingId: String, generation: Int, runId: String, error: String, retryAt: Date? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.failMeetingTranscript, meetingId: meetingId, id: id)
        command.generation = generation
        command.runId = runId
        command.error = error
        command.retryAt = retryAt
        return command
    }
}

/// One final line of the live transcript, as `reportMeetingLiveText` carries it.
nonisolated struct PickyMeetingLiveTextLine: Codable, Equatable, Sendable {
    /// Where in the recording the line was said, in milliseconds.
    let atMs: Int
    let speaker: PickyMeetingSpeaker?
    let text: String

    init(atMs: Int, speaker: PickyMeetingSpeaker? = nil, text: String) {
        self.atMs = atMs
        self.speaker = speaker
        self.text = text
    }
}

/// The `lines` of a command: plain text lines (autocomplete) or the live transcript lines a meeting worker reports.
nonisolated enum PickyCommandLines: Codable, Equatable, Sendable {
    case text([String])
    case meetingLive([PickyMeetingLiveTextLine])

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .text(let lines): try container.encode(lines)
        case .meetingLive(let lines): try container.encode(lines)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let text = try? container.decode([String].self) {
            self = .text(text)
        } else {
            self = .meetingLive(try container.decode([PickyMeetingLiveTextLine].self))
        }
    }
}

nonisolated enum PickyMeetingHandOffMode: String, Equatable, Sendable {
    case each, group
}

nonisolated enum PickyMeetingCaptureState: String, Codable, Equatable, Sendable {
    case started, paused, resumed, finished, failed
}

// The shared `mode` field of the command envelope also carries the hand-off modes.
extension PickyCommandMode {
    init(_ mode: PickyMeetingHandOffMode) {
        switch mode {
        case .each: self = .each
        case .group: self = .group
        }
    }
}

/// The `query` of a command: a repository question (`queryRepository`) or the words `searchMeetings` looks for.
nonisolated enum PickyCommandQuery: Codable, Equatable, Sendable {
    case repository(PickyRepositoryQuery)
    case text(String)

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .repository(let query): try container.encode(query)
        case .text(let text): try container.encode(text)
        }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let text = try? container.decode(String.self) {
            self = .text(text)
        } else {
            self = .repository(try container.decode(PickyRepositoryQuery.self))
        }
    }
}
