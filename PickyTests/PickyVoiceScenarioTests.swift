//
//  PickyVoiceScenarioTests.swift
//  PickyTests
//
//  Step 3b-1 of docs/multi-platform-plan.md. The files in contracts/voice/ freeze what a push-to-talk
//  turn shows and says as data: a list of events with the time each one arrives, and after each event
//  the record users meet (cursor phase, bubble text, what is spoken and queued, the commands the app
//  sends out). This file plays every file through the production machine it names and compares the
//  record after each step. A second implementation (a web client, an OS adapter) must give the same
//  records. contracts/voice/README.md is the format.
//
//  On any mismatch the actual records are written to a temporary folder and the test fails with the
//  scenario name, the step, and both records, so a new expectation is recorded by running, then
//  reading the value against the machine's source before it is committed.
//

import Foundation
import Testing
@testable import Picky

/// Every scenario file is played here, so a file added for another implementation cannot go unrun.
private let voiceScenarioNames = [
    "01-press.cursor",
    "01-press.interaction",
    "02-release.cursor",
    "02-release.interaction",
    "03-final-transcript.cursor",
    "03-final-transcript.interaction",
    "04-reply-arrives.cursor",
    "04-reply-arrives.interaction",
    "05-second-reply-queues.cursor",
    "05-second-reply-queues.interaction",
    "06-speech-ends-before-minimum-display.cursor",
    "06-speech-ends-before-minimum-display.interaction",
    "07-minimum-display-timer-fires.cursor",
    "07-minimum-display-timer-fires.interaction",
    "08-press-while-speaking.cursor",
    "08-press-while-speaking.interaction",
]

struct PickyVoiceScenarioTests {
    @Test func everyScenarioFileIsPlayed() throws {
        let names = try fixtureURLs(in: "contracts/voice").map { $0.deletingPathExtension().lastPathComponent }
        #expect(names == voiceScenarioNames)
    }

    @Test(arguments: voiceScenarioNames)
    @MainActor
    func theProductionMachineGivesTheRecordedAnswers(name: String) throws {
        let url = try #require(try fixtureURLs(in: "contracts/voice").first {
            $0.deletingPathExtension().lastPathComponent == name
        })
        let scenario = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))
        let machine = try #require(scenario["machine"]?.stringValue, "\(name): no machine")
        let steps = try #require(scenario["steps"]?.arrayValue, "\(name): no steps")

        var actualRecords: [JSONValue] = []
        var failures: [String] = []
        switch machine {
        case "interaction":
            var player = VoiceScenarioInteractionPlayer()
            for (index, step) in steps.enumerated() {
                let actual = try player.play(step, name: name, index: index)
                actualRecords.append(actual)
                if let message = VoiceScenarioComparison.mismatch(step: step, actual: actual, name: name, index: index) {
                    failures.append(message)
                }
            }
        case "cursor":
            var player = VoiceScenarioCursorPlayer()
            for (index, step) in steps.enumerated() {
                let actual = try player.play(step, name: name, index: index)
                actualRecords.append(actual)
                if let message = VoiceScenarioComparison.mismatch(step: step, actual: actual, name: name, index: index) {
                    failures.append(message)
                }
            }
        default:
            Issue.record("\(name): unknown machine \(machine)")
        }

        if !failures.isEmpty {
            let dumped = VoiceScenarioComparison.dump(actualRecords, name: name)
            Issue.record("\(failures.joined(separator: "\n\n"))\n\nactual records of every step: \(dumped)")
        }
    }
}

// MARK: - Comparison

@MainActor
private enum VoiceScenarioComparison {
    /// Returns a failure message when the step's `expect` differs from the record. A step without
    /// `expect` only sets the machine up. Effects compare as a set unless the step says
    /// `orderedEffects`, so a reorder that changes nothing users or the outside can tell stays legal.
    static func mismatch(step: JSONValue, actual: JSONValue, name: String, index: Int) -> String? {
        guard let expected = step["expect"] else { return nil }
        let orderMatters = step["orderedEffects"]?.boolValue == true
        if normalized(expected, orderedEffects: orderMatters) == normalized(actual, orderedEffects: orderMatters) {
            return nil
        }
        let event = step["event"].map(describeEvent) ?? "?"
        return """
        scenario \(name), step \(index) (\(event)) does not match
        expected: \(pretty(expected))
        actual:   \(pretty(actual))
        """
    }

    static func dump(_ records: [JSONValue], name: String) -> String {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("picky-voice-scenario-actual", isDirectory: true)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent("\(name).json")
        try? Data(pretty(.array(records)).utf8).write(to: file)
        return file.path
    }

    static func pretty(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .prettyPrinted, .withoutEscapingSlashes]
        return (try? String(decoding: encoder.encode(value), as: UTF8.self)) ?? "\(value)"
    }

    private static func describeEvent(_ event: JSONValue) -> String {
        event.objectValue?.keys.first ?? "?"
    }

    /// The effects list becomes a sorted list of canonical strings when order does not matter.
    private static func normalized(_ record: JSONValue, orderedEffects: Bool) -> JSONValue {
        guard !orderedEffects, case .object(var fields) = record, case .array(let effects)? = fields["effects"] else {
            return record
        }
        fields["effects"] = .array(effects.map(canonical).sorted().map(JSONValue.string))
        return .object(fields)
    }

    private static func canonical(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return (try? String(decoding: encoder.encode(value), as: UTF8.self)) ?? "\(value)"
    }
}

// MARK: - Interaction machine (PickyInteractionReducer)

@MainActor
private struct VoiceScenarioInteractionPlayer {
    private var state = PickyInteractionState()

    mutating func play(_ step: JSONValue, name: String, index: Int) throws -> JSONValue {
        let context = "\(name) step \(index)"
        let envelope = try Self.envelope(step, context: context)
        let transition = PickyInteractionReducer.reduce(state: state, envelope: envelope)
        state = transition.state
        return Self.record(transition)
    }

    private static func envelope(_ step: JSONValue, context: String) throws -> PickyInteractionEnvelope {
        let id = try #require(step["id"]?.stringValue.flatMap(UUID.init(uuidString:)), "\(context): no id")
        let event = try #require(step["event"], "\(context): no event")
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let decodedEvent = try decoder.decode(PickyInteractionEvent.self, from: JSONEncoder().encode(event))
        let correlation = try step["correlation"].map {
            try decoder.decode(PickyInteractionCorrelation.self, from: JSONEncoder().encode($0))
        } ?? PickyInteractionCorrelation(source: .unknown)
        return PickyInteractionEnvelope(
            id: id,
            occurredAt: VoiceScenarioClock.date(at: step),
            event: decodedEvent,
            correlation: correlation
        )
    }

    /// What users meet after one event. Empty and false fields are left out so a record stays short.
    private static func record(_ transition: PickyInteractionTransition) -> JSONValue {
        let state = transition.state
        let projection = PickyInteractionProjection(state: state)
        var fields: [String: JSONValue] = [
            "input": .string(inputName(state.input)),
            "output": .string(outputName(state.output)),
            "effects": .array(transition.effects.map(effectRecord)),
        ]
        if case .waitingForAgent(_, _, let prompt?) = state.output { fields["prompt"] = .string(prompt) }
        if case .speaking(_, _, let text, _, _, let finishPending) = state.output {
            fields["speaking"] = .string(text)
            if finishPending { fields["finishPending"] = .bool(true) }
        }
        if let bubble = projection.latestDisplayText { fields["bubble"] = .string(bubble) }
        if !state.queuedSpeechReplies.isEmpty {
            fields["queued"] = .array(state.queuedSpeechReplies.map { .string($0.text) })
        }
        let overlay = overlayReasons(state.overlay)
        if !overlay.isEmpty { fields["overlay"] = .array(overlay.map(JSONValue.string)) }
        if case .hiding = state.overlay { fields["hiding"] = .bool(true) }
        if transition.journalRecords.contains(where: { $0.kind == .staleEvent }) { fields["ignored"] = .bool(true) }
        return .object(fields)
    }

    private static func inputName(_ input: PickyInputPhase) -> String {
        switch input {
        case .idle: "idle"
        case .voiceListening: "listening"
        case .voiceFinalizing: "finalizing"
        case .voiceSubmitting: "submitting"
        case .textSubmitting: "typing"
        }
    }

    private static func outputName(_ output: PickyOutputPhase) -> String {
        switch output {
        case .idle: "idle"
        case .waitingForAgent: "waiting"
        case .showingTextReply: "textReply"
        case .speaking: "speaking"
        case .suppressedReply: "suppressed"
        }
    }

    private static func overlayReasons(_ overlay: PickyOverlayPhase) -> [String] {
        switch overlay {
        case .hidden: []
        case .visible(let reasons): reasons.map(\.rawValue).sorted()
        case .hiding(_, let reason): [reason.rawValue]
        }
    }

    private static func ownerName(_ owner: PickyContextOwner) -> String {
        switch owner {
        case .text: "text"
        case .quickInputText: "quickInputText"
        case .voice: "voice"
        case .metadataText: "metadataText"
        case .metadataVoice: "metadataVoice"
        case .metadataQuickInput: "metadataQuickInput"
        case .cli: "cli"
        case .remote: "remote"
        case .guide: "guide"
        case .system: "system"
        case .unknown: "unknown"
        }
    }

    /// One record per effect. The switch has no default: a new effect case breaks the build here, so
    /// it cannot reach the outside without a decision on how a fixture names it. Geometry stays out:
    /// pointer and annotation effects carry only their ids.
    private static func effectRecord(_ effect: PickyInteractionEffect) -> JSONValue {
        switch effect {
        case .startDictation(let inputID):
            VoiceScenarioEffect.make("startDictation", ["inputID": .uuid(inputID)])
        case .stopDictation(let inputID):
            VoiceScenarioEffect.make("stopDictation", ["inputID": .uuid(inputID)])
        case .captureVoiceContext(let inputID, let transcript, let targetSessionID):
            VoiceScenarioEffect.make("captureVoiceContext", [
                "inputID": .uuid(inputID), "transcript": .string(transcript), "targetSessionID": .optionalString(targetSessionID),
            ])
        case .recordContextOwnership(let inputID, let contextID, let owner):
            VoiceScenarioEffect.make("recordContextOwnership", [
                "inputID": .uuid(inputID), "contextID": .string(contextID), "owner": .string(ownerName(owner)),
            ])
        case .submitMain(let inputID, let transcript, let context):
            VoiceScenarioEffect.make("submitMain", [
                "inputID": .uuid(inputID), "transcript": .string(transcript), "contextID": .string(context.id),
            ])
        case .followUpPickle(let inputID, let sessionID, let transcript, let context):
            VoiceScenarioEffect.make("followUpPickle", [
                "inputID": .uuid(inputID), "sessionID": .string(sessionID), "transcript": .string(transcript),
                "contextID": .string(context.id),
            ])
        case .captureTextContext(let inputID, let text):
            VoiceScenarioEffect.make("captureTextContext", ["inputID": .uuid(inputID), "text": .string(text)])
        case .submitText(let inputID, let context, let text):
            VoiceScenarioEffect.make("submitText", [
                "inputID": .uuid(inputID), "contextID": .string(context.id), "text": .string(text),
            ])
        case .speak(let speechID, let text, let contextID):
            VoiceScenarioEffect.make("speak", [
                "speechID": .uuid(speechID), "text": .string(text), "contextID": .optionalString(contextID),
            ])
        case .prefetchSpeech(let text):
            VoiceScenarioEffect.make("prefetchSpeech", ["text": .string(text)])
        case .stopSpeech(let reason, let speechID):
            VoiceScenarioEffect.make("stopSpeech", [
                "reason": .string(reason.rawValue), "speechID": .optionalUUID(speechID),
            ])
        case .scheduleMinimumDisplay(let timerID, let speechID, let inputID, let delay):
            VoiceScenarioEffect.make("scheduleMinimumDisplay", [
                "timerID": .uuid(timerID), "speechID": .optionalUUID(speechID), "inputID": .optionalUUID(inputID),
                "delay": .number(delay),
            ])
        case .showOverlay(let reason):
            VoiceScenarioEffect.make("showOverlay", ["reason": .string(reason.rawValue)])
        case .scheduleTransientHide(let timerID, let delay):
            VoiceScenarioEffect.make("scheduleTransientHide", ["timerID": .uuid(timerID), "delay": .number(delay)])
        case .cancelTransientHide(let timerID):
            VoiceScenarioEffect.make("cancelTransientHide", ["timerID": .optionalUUID(timerID)])
        case .startPointerAnimation(let target):
            VoiceScenarioEffect.make("startPointerAnimation", ["pointerID": .string(target.id)])
        case .setPointerReturnsToCursor(let pointerID, let returnsToCursor):
            VoiceScenarioEffect.make("setPointerReturnsToCursor", [
                "pointerID": .string(pointerID), "returnsToCursor": .bool(returnsToCursor),
            ])
        case .setPointerParksAtTarget(let pointerID, let parksAtTarget):
            VoiceScenarioEffect.make("setPointerParksAtTarget", [
                "pointerID": .string(pointerID), "parksAtTarget": .bool(parksAtTarget),
            ])
        case .advancePointerAnimation(let pointerID):
            VoiceScenarioEffect.make("advancePointerAnimation", ["pointerID": .string(pointerID)])
        case .cancelPointerAnimation(let pointerID):
            VoiceScenarioEffect.make("cancelPointerAnimation", ["pointerID": .optionalString(pointerID)])
        case .scheduleAnnotationReveal(let id, let delay):
            VoiceScenarioEffect.make("scheduleAnnotationReveal", ["id": .uuid(id), "delay": .number(delay)])
        case .scheduleAnnotationRecoveryExpiry(_, let delay):
            VoiceScenarioEffect.make("scheduleAnnotationRecoveryExpiry", ["delay": .number(delay)])
        }
    }
}

// MARK: - Cursor voice machine (PickyVoiceInteractionMachine)

@MainActor
private struct VoiceScenarioCursorPlayer {
    private var state = PickyVoiceInteractionState()

    mutating func play(_ step: JSONValue, name: String, index: Int) throws -> JSONValue {
        let context = "\(name) step \(index)"
        let event = try Self.event(step, context: context)
        let transition = PickyVoiceInteractionMachine.reduce(state: state, event: event)
        state = transition.state
        return Self.record(transition)
    }

    /// The machine's events are not `Codable`, so a fixture writes each as `{ "<case>": { fields } }`
    /// with the case's own argument names. `now` is not written: it is the step's time.
    private static func event(_ step: JSONValue, context: String) throws -> PickyVoiceInteractionEvent {
        let now = VoiceScenarioClock.date(at: step)
        let wrapper = try #require(step["event"]?.objectValue, "\(context): no event")
        let (caseName, payload) = try #require(wrapper.first, "\(context): empty event")
        let fields = payload.objectValue ?? [:]
        func uuid(_ key: String) throws -> UUID {
            try #require(fields[key]?.stringValue.flatMap(UUID.init(uuidString:)), "\(context): \(caseName).\(key) is not a UUID")
        }
        func optionalUUID(_ key: String) -> UUID? { fields[key]?.stringValue.flatMap(UUID.init(uuidString:)) }
        func string(_ key: String) throws -> String {
            try #require(fields[key]?.stringValue, "\(context): \(caseName).\(key) is not a string")
        }
        switch caseName {
        case "pttPressed":
            return .pttPressed(inputID: try uuid("inputID"), targetSessionID: fields["targetSessionID"]?.stringValue)
        case "pttReleased":
            return .pttReleased(inputID: try uuid("inputID"))
        case "sttPartial":
            return .sttPartial(inputID: try uuid("inputID"), text: try string("text"))
        case "sttFinal":
            return .sttFinal(inputID: try uuid("inputID"), text: try string("text"), now: now)
        case "sttFailed":
            return .sttFailed(inputID: try uuid("inputID"), message: try string("message"))
        case "loadingStarted":
            let visibility: PickyVoicePromptBubbleVisibility = fields["promptBubbleVisibility"]?.stringValue == "hidden" ? .hidden : .visible
            return .loadingStarted(
                inputID: optionalUUID("inputID"),
                transcript: fields["transcript"]?.stringValue,
                targetSessionID: fields["targetSessionID"]?.stringValue,
                now: now,
                promptBubbleVisibility: visibility
            )
        case "agentReply":
            return .agentReply(
                text: try string("text"),
                shouldSpeak: fields["shouldSpeak"]?.boolValue ?? true,
                speechID: try uuid("speechID"),
                timerID: try uuid("timerID"),
                inputID: optionalUUID("inputID"),
                now: now
            )
        case "textReply":
            return .textReply(text: try string("text"))
        case "speechFinished":
            return .speechFinished(speechID: try uuid("speechID"), now: now)
        case "speechFailed":
            return .speechFailed(speechID: try uuid("speechID"), now: now)
        case "speechInterrupted":
            return .speechInterrupted(speechID: optionalUUID("speechID"))
        case "minimumDisplayTimerFired":
            return .minimumDisplayTimerFired(timerID: try uuid("timerID"), now: now)
        case "promptBubbleAutoHide":
            return .promptBubbleAutoHide
        case "abort":
            return .abort
        case "reset":
            return .reset
        default:
            Issue.record("\(context): unknown cursor event \(caseName)")
            throw VoiceScenarioError.unknownEvent(caseName)
        }
    }

    /// What users meet after one event: the cursor's phase, the prompt and reply bubbles, what waits
    /// to be read, and the commands the machine asks the app for.
    private static func record(_ transition: PickyVoiceInteractionTransition) -> JSONValue {
        let state = transition.state
        let projection = state.projection
        var fields: [String: JSONValue] = [
            "cursor": .string(cursorName(projection.voiceState)),
            "effects": .array(transition.effects.map(effectRecord)),
        ]
        switch projection.promptBubbleState {
        case .hidden: break
        case .recognizing: fields["promptRecognizing"] = .bool(true)
        case .recognized(let text): fields["prompt"] = .string(text)
        }
        if let response = state.context.responseBubbleText { fields["response"] = .string(response) }
        if state.context.isSpeechFinishPending { fields["finishPending"] = .bool(true) }
        if !state.context.speechQueue.isEmpty {
            fields["queued"] = .array(state.context.speechQueue.map { .string($0.text) })
        }
        return .object(fields)
    }

    private static func cursorName(_ state: CompanionVoiceState) -> String {
        switch state {
        case .idle: "idle"
        case .listening: "listening"
        case .processing: "processing"
        case .responding: "responding"
        }
    }

    /// No default, for the same reason as the interaction mirror.
    private static func effectRecord(_ effect: PickyVoiceInteractionEffect) -> JSONValue {
        switch effect {
        case .startDictation(let inputID):
            VoiceScenarioEffect.make("startDictation", ["inputID": .uuid(inputID)])
        case .stopDictation(let inputID):
            VoiceScenarioEffect.make("stopDictation", ["inputID": .uuid(inputID)])
        case .captureContext(let inputID, let transcript, let targetSessionID):
            VoiceScenarioEffect.make("captureContext", [
                "inputID": .uuid(inputID), "transcript": .string(transcript), "targetSessionID": .optionalString(targetSessionID),
            ])
        case .submitMain(let inputID, let transcript):
            VoiceScenarioEffect.make("submitMain", ["inputID": .uuid(inputID), "transcript": .string(transcript)])
        case .followUpPickle(let inputID, let sessionID, let transcript):
            VoiceScenarioEffect.make("followUpPickle", [
                "inputID": .uuid(inputID), "sessionID": .string(sessionID), "transcript": .string(transcript),
            ])
        case .steerPickle(let inputID, let sessionID, let transcript):
            VoiceScenarioEffect.make("steerPickle", [
                "inputID": .uuid(inputID), "sessionID": .string(sessionID), "transcript": .string(transcript),
            ])
        case .speak(let speechID, let text):
            VoiceScenarioEffect.make("speak", ["speechID": .uuid(speechID), "text": .string(text)])
        case .stopSpeech(let speechID):
            VoiceScenarioEffect.make("stopSpeech", ["speechID": .optionalUUID(speechID)])
        case .abortMainAgent:
            VoiceScenarioEffect.make("abortMainAgent", [:])
        case .abortPickle(let sessionID):
            VoiceScenarioEffect.make("abortPickle", ["sessionID": .string(sessionID)])
        case .scheduleMinimumDisplay(let timerID, let speechID, let inputID, let delay):
            VoiceScenarioEffect.make("scheduleMinimumDisplay", [
                "timerID": .uuid(timerID), "speechID": .uuid(speechID), "inputID": .optionalUUID(inputID), "delay": .number(delay),
            ])
        case .schedulePromptBubbleAutoHide:
            VoiceScenarioEffect.make("schedulePromptBubbleAutoHide", [:])
        case .scheduleTransientHide:
            VoiceScenarioEffect.make("scheduleTransientHide", [:])
        }
    }
}

// MARK: - Shared pieces

private enum VoiceScenarioError: Error {
    case unknownEvent(String)
}

private enum VoiceScenarioClock {
    /// Scenario time zero. A step's `at` is seconds from here.
    static let start = Date(timeIntervalSince1970: 1_800_000_000)

    static func date(at step: JSONValue) -> Date {
        start.addingTimeInterval(step["at"]?.numberValue ?? 0)
    }
}

/// A field that is `nil` is left out of an effect's record, so a fixture only names what is set.
private enum VoiceScenarioEffectField {
    case value(JSONValue)
    case absent

    static func string(_ text: String) -> Self { .value(.string(text)) }
    static func bool(_ flag: Bool) -> Self { .value(.bool(flag)) }
    static func number(_ number: Double) -> Self { .value(.number(number)) }
    static func uuid(_ id: UUID) -> Self { .value(.string(id.uuidString.lowercased())) }
    static func optionalString(_ text: String?) -> Self { text.map(Self.string) ?? .absent }
    static func optionalUUID(_ id: UUID?) -> Self { id.map(Self.uuid) ?? .absent }
}

private enum VoiceScenarioEffect {
    static func make(_ kind: String, _ fields: [String: VoiceScenarioEffectField]) -> JSONValue {
        var object: [String: JSONValue] = ["kind": .string(kind)]
        for (key, field) in fields {
            if case .value(let value) = field { object[key] = value }
        }
        return .object(object)
    }
}

private extension JSONValue {
    subscript(key: String) -> JSONValue? {
        if case .object(let fields) = self { return fields[key] }
        return nil
    }

    var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    var numberValue: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    var boolValue: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    var arrayValue: [JSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    var objectValue: [String: JSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }
}
