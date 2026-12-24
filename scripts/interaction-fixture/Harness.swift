// Plays inputs through Picky's Swift interaction machines. One JSON object per line in, one per line out:
//   { "machine": "interaction" | "cursor" | "text" | "policy" | "guide" | "settle" | "scene" | "stability" | "misc", ... }
//   → { "records": [...], "digest": "...", "full": [...] when "full": true }
// The record of a step is built by the app's own scenario test (PickyTests/PickyVoiceScenarioTests.swift), copied in by build time.
import Foundation
import Testing
@testable import Picky

let start = Date(timeIntervalSince1970: 1_800_000_000)
func at(_ seconds: Double) -> Date { start.addingTimeInterval(seconds) }

let decoder: JSONDecoder = {
    let decoder = JSONDecoder()
    // A context's capture time is ISO 8601; a state's dates are seconds from the scenario's start.
    decoder.dateDecodingStrategy = .custom { decoder in
        let container = try decoder.singleValueContainer()
        if let seconds = try? container.decode(Double.self) { return at(seconds) }
        return ISO8601DateFormatter().date(from: try container.decode(String.self))!
    }
    return decoder
}()

func decode<T: Decodable>(_ type: T.Type, _ value: Any) throws -> T {
    try decoder.decode(type, from: JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]))
}

func json(_ value: JSONValue) -> Any {
    try! JSONSerialization.jsonObject(with: JSONEncoder().encode(value), options: [.fragmentsAllowed])
}

@MainActor func replaceNames(_ value: Any, _ names: RevealNames) -> Any {
    if let text = value as? String { return names.idByName[text]?.uuidString ?? text }
    if let list = value as? [Any] { return list.map { replaceNames($0, names) } }
    if let fields = value as? [String: Any] { return fields.mapValues { replaceNames($0, names) } }
    return value
}

@MainActor func playInteraction(_ input: [String: Any], records wantsRecords: Bool) throws -> (records: [Any], full: [String]) {
    let names = RevealNames()
    let canon = Canon(names: names)
    var state = PickyInteractionState()
    if let initial = input["initial"] as? [String: Any] {
        var fields: [String: Any] = [
            "input": ["idle": [:]], "output": ["idle": [:]], "pointer": ["idle": [:]], "overlay": ["hidden": [:]], "pendingTextInputs": [Any](),
            "pendingVoiceInputs": [Any](), "contextOwnership": [String: Any](), "queuedSpeechReplies": [Any](),
        ]
        fields.merge(initial) { $1 }
        state = try decode(PickyInteractionState.self, fields)
    }
    var records: [Any] = []
    var full: [String] = []
    for step in input["steps"] as! [[String: Any]] {
        let event = try decode(PickyInteractionEvent.self, replaceNames(step["event"]!, names))
        let correlation = try step["correlation"].map { try decode(PickyInteractionCorrelation.self, $0) } ?? PickyInteractionCorrelation(source: .unknown)
        let envelope = PickyInteractionEnvelope(
            id: UUID(uuidString: step["id"] as! String)!, occurredAt: at((step["at"] as! NSNumber).doubleValue), event: event, correlation: correlation
        )
        let known = Set(state.pendingAgentAnnotations.map(\.id))
        let transition = PickyInteractionReducer.reduce(state: state, envelope: envelope)
        state = transition.state
        if case .agentAnnotationsRequested(let mode, let annotations) = event, mode != .clear {
            // A drawing dropped at once by the limit of 24 is known only from the timer it asked for.
            let scheduled = transition.effects.compactMap { effect -> UUID? in
                if case .scheduleAnnotationReveal(let id, _) = effect { id } else { nil }
            }
            let fresh = scheduled.count == annotations.count ? scheduled : state.pendingAgentAnnotations.map(\.id).filter { !known.contains($0) }
            for (offset, id) in fresh.enumerated() {
                let name = "reveal-\(names.made + annotations.count - fresh.count + offset + 1)"
                names.nameByID[id] = name
                names.idByName[name] = id
            }
            names.made += annotations.count
        }
        full.append(canon.transition(transition))
        guard wantsRecords else { continue }
        var record = json(VoiceScenarioInteractionPlayer.record(transition)) as! [String: Any]
        record["effects"] = (record["effects"] as! [[String: Any]]).map { effect -> [String: Any] in
            var effect = effect
            if let id = (effect["id"] as? String).flatMap(UUID.init(uuidString:)) { effect["id"] = names.nameByID[id] ?? effect["id"] }
            if let delay = effect["delay"] as? NSNumber { effect["delay"] = (delay.doubleValue * 1e6).rounded() / 1e6 }
            return effect
        }
        if input["record"] as? String == "drawings" {
            let projection = PickyInteractionProjection(state: state)
            let shown = projection.agentAnnotations
            if !shown.isEmpty { record["drawings"] = shown.map(\.id) }
            if shown.contains(where: \.spotlight) { record["spotlights"] = shown.filter(\.spotlight).map(\.id) }
            if projection.showsAgentAnnotationDismissControl { record["dismissControl"] = true }
            if let pointer = projection.pointerTarget { record["pointer"] = pointer.id }
            if projection.isWaitingForCursorResponse { record["waitingAtCursor"] = true }
            if let upcoming = projection.readingPosition?.upcoming, !upcoming.isEmpty { record["upcoming"] = upcoming }
        }
        records.append(record)
    }
    return (records, full)
}

@MainActor func playCursor(_ input: [String: Any]) throws -> (records: [Any], full: [String]) {
    let canon = Canon(names: RevealNames())
    var state = PickyVoiceInteractionState()
    var records: [Any] = []
    var full: [String] = []
    for step in input["steps"] as! [[String: Any]] {
        let event = try VoiceScenarioCursorPlayer.event(try decode(JSONValue.self, step), context: "")
        let transition = PickyVoiceInteractionMachine.reduce(state: state, event: event)
        state = transition.state
        records.append(json(VoiceScenarioCursorPlayer.record(transition)))
        full.append(canon.cursor(transition))
    }
    return (records, full)
}

@MainActor func answer(_ input: [String: Any]) throws -> [String: Any] {
    let (records, full): ([Any], [String]) = switch input["machine"] as! String {
    case "interaction": try playInteraction(input, records: input["digestOnly"] == nil)
    case "cursor": try playCursor(input)
    default: try playPure(input)
    }
    var output: [String: Any] = ["digest": digest(full)]
    if input["digestOnly"] == nil { output["records"] = records }
    if input["full"] != nil { output["full"] = full }
    return output
}

@main struct Harness {
    static func main() throws {
        setvbuf(stdout, nil, _IOLBF, 0)
        while let line = readLine(strippingNewline: true) {
            try autoreleasepool {
                let output = try answer(try JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any])
                print(String(decoding: try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self))
            }
        }
    }
}
