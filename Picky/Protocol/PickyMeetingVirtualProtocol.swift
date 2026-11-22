//
//  PickyMeetingVirtualProtocol.swift
//  Picky
//
//  Wire models of virtual meetings (docs/virtual-meeting-plan.md, docs/virtual-meeting-implementation.md 4): a spoken 1:1 with Picky
//  wearing a persona, kept as a meeting of source `virtual`. The records it adds to a meeting (`virtual`, `persona`, the notes'
//  `feedback`), the snapshot's personas, and the `meetingReplyChunk` event are read with the other meeting messages in
//  PickyMeetingProtocol.swift; this file holds their types and the commands: starting and continuing a conversation, the personas,
//  and the worker's utterances, spoken sentences, and cancels. The TypeScript side is the "Virtual meetings" part of
//  agentd/src/domain/meeting.ts and agentd/src/host/meeting-protocol.ts.
//

import Foundation

// MARK: - Records

/// How the user talks in a virtual meeting: holding the voice shortcut, or just speaking (the app finds the end of speech).
nonisolated enum PickyMeetingTalkMode: String, Codable, Equatable, Hashable, Sendable {
    case pushToTalk, handsFree

    /// A mode a later Host adds reads as push to talk, which needs nothing the Mac may lack, instead of failing the whole list.
    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .pushToTalk
    }
}

/// Who opens a virtual meeting's conversation: the persona (it hears the agenda and asks first) or the user.
nonisolated enum PickyMeetingPersonaOpens: String, Codable, Equatable, Hashable, Sendable {
    case persona, me

    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .persona
    }
}

/// The Host's limits for a persona (`agentd/src/domain/meeting.ts`), and the name the other side has without one.
nonisolated enum PickyMeetingPersonaLimits {
    static let nameMaxLength = 60
    static let descriptionMaxLength = 2000
    static let feedbackMaxLength = 1000
    /// `MEETING_NO_PERSONA_NAME`: with no persona Picky talks as itself, and the transcript names the other side so.
    static let noPersonaName = "Picky"
    /// `MEETING_PERSONA_VOICE`: the transcript voice of the persona's lines.
    static let personaVoice = 1
}

/// What the user writes of a persona. `name` is absent only for the one-time persona of `startVirtualMeeting`.
nonisolated struct PickyMeetingPersonaInput: Codable, Equatable, Sendable {
    let name: String?
    /// Character, way of speaking, what it presses on. It becomes part of the conversation's system prompt.
    let description: String
    let opens: PickyMeetingPersonaOpens
    /// What the feedback after the meeting looks at. Empty: what went well and what to change.
    let feedback: String

    init(name: String?, description: String, opens: PickyMeetingPersonaOpens = .persona, feedback: String = "") {
        self.name = name
        self.description = description
        self.opens = opens
        self.feedback = feedback
    }
}

/// A persona the user can talk with. The ones the list starts with were only seeded once: every persona is the user's own to edit
/// or delete, and a deleted one does not come back.
nonisolated struct PickyMeetingPersona: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let description: String
    let opens: PickyMeetingPersonaOpens
    let feedback: String
    let createdAt: Date
    let updatedAt: Date

    init(id: String, name: String, description: String, opens: PickyMeetingPersonaOpens = .persona, feedback: String = "", createdAt: Date, updatedAt: Date? = nil) {
        self.id = id
        self.name = name
        self.description = description
        self.opens = opens
        self.feedback = feedback
        self.createdAt = createdAt
        self.updatedAt = updatedAt ?? createdAt
    }

    private enum CodingKeys: String, CodingKey { case id, name, description, opens, feedback, createdAt, updatedAt }

    /// The Host's schema defaults `opens` and `feedback`.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        description = try container.decode(String.self, forKey: .description)
        opens = try container.decodeIfPresent(PickyMeetingPersonaOpens.self, forKey: .opens) ?? .persona
        feedback = try container.decodeIfPresent(String.self, forKey: .feedback) ?? ""
        createdAt = try container.decode(Date.self, forKey: .createdAt)
        updatedAt = try container.decodeIfPresent(Date.self, forKey: .updatedAt) ?? createdAt
    }

    /// What a save of this persona sends, with the changes the editor made.
    var input: PickyMeetingPersonaInput { PickyMeetingPersonaInput(name: name, description: description, opens: opens, feedback: feedback) }
}

/// What lists show of a virtual meeting: who the user talks with, and how.
nonisolated struct PickyMeetingVirtual: Codable, Equatable, Hashable, Sendable {
    /// The persona's name as it was when the meeting started, or `Picky` with no persona. Transcripts name the other side by it.
    let personaName: String
    let mode: PickyMeetingTalkMode
    /// The meeting is paused because nobody spoke for a while (hands-free), not because the user paused it.
    let pausedBySilence: Bool?

    init(personaName: String, mode: PickyMeetingTalkMode, pausedBySilence: Bool? = nil) {
        self.personaName = personaName
        self.mode = mode
        self.pausedBySilence = pausedBySilence
    }

    var isPausedBySilence: Bool { pausedBySilence == true }
}

/// The persona of one virtual meeting, copied when it started: editing or deleting the persona later leaves the meeting as it was.
/// `description` is empty when the user chose no persona.
nonisolated struct PickyMeetingVirtualPersona: Codable, Equatable, Sendable {
    /// The persona it was copied from; absent for a one-time persona and for no persona.
    let id: String?
    let description: String
    let opens: PickyMeetingPersonaOpens
    let feedback: String

    init(id: String? = nil, description: String, opens: PickyMeetingPersonaOpens = .me, feedback: String = "") {
        self.id = id
        self.description = description
        self.opens = opens
        self.feedback = feedback
    }
}

/// The conversation part of a capture request: the worker runs its conversation engine instead of capturing the system's sound.
nonisolated struct PickyMeetingConversationRequest: Decodable, Equatable, Sendable {
    let mode: PickyMeetingTalkMode
    let personaName: String
    /// The last turn the Host has an utterance for; the app counts on from it (`start` and `resume`).
    let turn: Int
    /// `start` and `resume`: a reply to `turn` is being written now, so the app waits for it instead of listening.
    let replyPending: Bool
    /// `start`: how long the meeting's recording already is (a continued meeting); the new recording and its times go on from there.
    let offsetMs: Int

    init(mode: PickyMeetingTalkMode, personaName: String, turn: Int = 0, replyPending: Bool = false, offsetMs: Int = 0) {
        self.mode = mode
        self.personaName = personaName
        self.turn = turn
        self.replyPending = replyPending
        self.offsetMs = offsetMs
    }
}

nonisolated enum PickyMeetingReplyChunkKind: String, Decodable, Equatable, Sendable {
    case text, done, error

    /// A kind a later Host adds ends the reply as a failure, so the app never waits for a sentence that will not come.
    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .error
    }
}

/// Host to worker: the persona's reply to `turn`, a sentence at a time in order (`index` from 0), then `done`, or `error` when the
/// model failed. The app plays only the sentences of its current turn and drops any other's.
nonisolated struct PickyMeetingReplyChunk: Decodable, Equatable, Sendable {
    let meetingId: String
    let generation: Int
    let turn: Int
    let index: Int
    let kind: PickyMeetingReplyChunkKind
    /// `text`: the sentence. `error`: why, for the card.
    let text: String?

    init(meetingId: String, generation: Int, turn: Int, index: Int, kind: PickyMeetingReplyChunkKind, text: String? = nil) {
        self.meetingId = meetingId
        self.generation = generation
        self.turn = turn
        self.index = index
        self.kind = kind
        self.text = text
    }
}

extension PickyMeetingSummary {
    /// A conversation with a persona rather than a meeting the Mac heard.
    nonisolated var isVirtual: Bool { source == .virtual }

    /// The other side of a virtual meeting, by the name its transcript uses. Nil for any other meeting.
    nonisolated var virtualPersonaName: String? {
        guard isVirtual else { return nil }
        return virtual?.personaName ?? PickyMeetingPersonaLimits.noPersonaName
    }
}

extension PickyMeetingNotes {
    /// A virtual meeting's feedback when it says something.
    nonisolated var shownFeedback: String? {
        guard let feedback, !feedback.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return feedback
    }
}

// MARK: - Commands

extension PickyCommandEnvelope {
    /// Starts a virtual meeting now with `title` as its agenda. The other side is a saved persona (`personaId`), a one-time persona
    /// (`persona`, which `savePersona` also adds to the list), or with neither Picky as itself. `context` becomes the meeting's
    /// context (a link in it a material), and each of `materials` is added like `addMeetingMaterial`.
    static func startVirtualMeeting(
        title: String, personaId: String? = nil, persona: PickyMeetingPersonaInput? = nil, savePersona: Bool = false, context: String? = nil,
        materials: [String] = [], mode: PickyMeetingTalkMode, id: String = PickyMeetingCommandID.make()
    ) -> PickyCommandEnvelope {
        var command = meetingCommand(.startVirtualMeeting, id: id)
        command.title = title
        command.personaId = personaId
        command.persona = persona
        if savePersona { command.savePersona = true }
        // The envelope's `context` is a context packet; this command's is text, sent under the same key.
        command.$context = context
        command.materials = materials.isEmpty ? nil : materials
        command.mode = PickyCommandMode(mode)
        return command
    }

    /// Opens a finished virtual meeting again. Without `mode` it talks the way it did.
    static func continueVirtualMeeting(_ meetingId: String, mode: PickyMeetingTalkMode? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.continueVirtualMeeting, meetingId: meetingId, id: id)
        command.mode = mode.map(PickyCommandMode.init)
        return command
    }

    static func listMeetingPersonas(id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        meetingCommand(.listMeetingPersonas, id: id)
    }

    /// Adds a persona, or with `personaId` changes one. Meetings already held keep the persona they had.
    static func saveMeetingPersona(_ persona: PickyMeetingPersonaInput, personaId: String? = nil, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.saveMeetingPersona, id: id)
        command.personaId = personaId
        command.persona = persona
        return command
    }

    static func deleteMeetingPersona(_ personaId: String, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.deleteMeetingPersona, id: id)
        command.personaId = personaId
        return command
    }

    /// The starting personas in the user's language. The Host takes them the first time only; the list is the user's after that.
    static func seedMeetingPersonas(_ personas: [PickyMeetingPersonaInput], id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.seedMeetingPersonas, id: id)
        command.personas = personas
        return command
    }

    // Worker, virtual meetings. The app counts the turns: each utterance of the user is a turn, from 1 on across pauses and continues,
    // and the persona's reply to it carries the same number (the opening reply is turn 0).

    /// The user said (or typed) something, `startMs` to `endMs` into the meeting's recording (a typed line has the moment it was sent as both).
    static func submitMeetingUtterance(
        _ meetingId: String, generation: Int, turn: Int, text: String, startMs: Int, endMs: Int, typed: Bool = false,
        id: String = PickyMeetingCommandID.make()
    ) -> PickyCommandEnvelope {
        var command = meetingCommand(.submitMeetingUtterance, meetingId: meetingId, id: id)
        command.generation = generation
        command.turn = turn
        command.text = text
        command.startMs = startMs
        command.endMs = endMs
        if typed { command.typed = true }
        return command
    }

    /// One sentence of the persona the user heard, to its end or until it was cut (`interrupted`).
    static func reportMeetingSpoken(
        _ meetingId: String, generation: Int, turn: Int, text: String, startMs: Int, endMs: Int, interrupted: Bool = false,
        id: String = PickyMeetingCommandID.make()
    ) -> PickyCommandEnvelope {
        var command = meetingCommand(.reportMeetingSpoken, meetingId: meetingId, id: id)
        command.generation = generation
        command.turn = turn
        command.text = text
        command.startMs = startMs
        command.endMs = endMs
        if interrupted { command.interrupted = true }
        return command
    }

    /// The user talked over the reply to `turn`: the Host stops writing it.
    static func cancelMeetingReply(_ meetingId: String, generation: Int, turn: Int, id: String = PickyMeetingCommandID.make()) -> PickyCommandEnvelope {
        var command = meetingCommand(.cancelMeetingReply, meetingId: meetingId, id: id)
        command.generation = generation
        command.turn = turn
        return command
    }
}

/// Why a meeting pauses when the user did not ask: `silence`, nobody spoke for a while in a hands-free virtual meeting.
nonisolated enum PickyMeetingPauseReason: String, Equatable, Sendable {
    case silence
}

/// The envelope's `context`: a context packet for every command but `startVirtualMeeting`, whose `context` is the meeting's context
/// as text. The wire has one key for both, so the envelope keeps both here and writes whichever is set; with neither the key is left
/// out, as an absent optional is. `$context` on the envelope is the text.
@propertyWrapper
struct PickyCommandContextField: Codable, Equatable {
    var wrappedValue: PickyContextPacket?
    private var text: String?

    init(wrappedValue: PickyContextPacket?) {
        self.wrappedValue = wrappedValue
    }

    var projectedValue: String? {
        get { text }
        set { text = newValue }
    }

    var isEmpty: Bool { wrappedValue == nil && text == nil }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let text = try? container.decode(String.self) {
            self.text = text
        } else {
            wrappedValue = try container.decode(PickyContextPacket.self)
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        if let wrappedValue {
            try container.encode(wrappedValue)
        } else if let text {
            try container.encode(text)
        } else {
            try container.encodeNil()
        }
    }
}

extension KeyedEncodingContainer {
    /// Leaves `context` out when the envelope has none, the way an absent optional is left out.
    mutating func encode(_ value: PickyCommandContextField, forKey key: Key) throws {
        guard !value.isEmpty else { return }
        try encodeIfPresent(value, forKey: key)
    }
}

extension KeyedDecodingContainer {
    /// A missing `context` is an empty field, not an error.
    func decode(_ type: PickyCommandContextField.Type, forKey key: Key) throws -> PickyCommandContextField {
        try decodeIfPresent(type, forKey: key) ?? PickyCommandContextField(wrappedValue: nil)
    }
}

extension PickyCommandMode {
    /// A virtual meeting's way of talking (`startVirtualMeeting`, `continueVirtualMeeting`).
    init(_ mode: PickyMeetingTalkMode) {
        switch mode {
        case .pushToTalk: self = .pushToTalk
        case .handsFree: self = .handsFree
        }
    }
}
