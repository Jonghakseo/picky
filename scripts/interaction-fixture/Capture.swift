// Runs the app's own reducer tests, unchanged, and writes down every transition they make, so the tests become scenarios without
// anyone retelling them. The types below shadow the app's by name inside this module and hand the work to them.
import Foundation
import Testing
@testable import Picky

nonisolated struct Step { let test: String; let before: PickyInteractionState; let envelope: PickyInteractionEnvelope; let after: PickyInteractionState }
nonisolated struct CursorStep { let test: String; let before: PickyVoiceInteractionState; let event: PickyVoiceInteractionEvent; let after: PickyVoiceInteractionState }

nonisolated final class Notes: @unchecked Sendable {
    static let shared = Notes()
    private let lock = NSLock()
    private(set) var steps: [Step] = []
    private(set) var cursorSteps: [CursorStep] = []
    func add(_ step: Step) { lock.withLock { steps.append(step) } }
    func add(_ step: CursorStep) { lock.withLock { cursorSteps.append(step) } }
}
nonisolated func testName() -> String { Test.current.map { "\($0.id)".components(separatedBy: "/").dropFirst(0).joined(separator: "/") } ?? "?" }

nonisolated enum PickyInteractionReducer {
    static let minimumDisplayDuration = Picky.PickyInteractionReducer.minimumDisplayDuration
    static let maximumAgentAnnotationCount = Picky.PickyInteractionReducer.maximumAgentAnnotationCount
    static let maximumInvalidatedVisualNarrationTurnCount = Picky.PickyInteractionReducer.maximumInvalidatedVisualNarrationTurnCount
    static let annotationRecoveryGraceAfterNarration = Picky.PickyInteractionReducer.annotationRecoveryGraceAfterNarration
    static func reduce(state: PickyInteractionState, envelope: PickyInteractionEnvelope) -> PickyInteractionTransition {
        let transition = Picky.PickyInteractionReducer.reduce(state: state, envelope: envelope)
        Notes.shared.add(Step(test: testName(), before: state, envelope: envelope, after: transition.state))
        return transition
    }
}

enum PickyVoiceInteractionMachine {
    static func reduce(state: PickyVoiceInteractionState, event: PickyVoiceInteractionEvent) -> PickyVoiceInteractionTransition {
        let transition = Picky.PickyVoiceInteractionMachine.reduce(state: state, event: event)
        Notes.shared.add(CursorStep(test: testName(), before: state, event: event, after: transition.state))
        return transition
    }
}

actor PickyInteractionRuntime: PickyInteractionRuntimeProtocol {
    private var state = PickyInteractionState()
    private var sequence: UInt64 = 0
    func dispatch(_ envelope: PickyInteractionEnvelope) -> PickyInteractionDispatchResult {
        sequence += 1
        let transition = PickyInteractionReducer.reduce(state: state, envelope: envelope)
        state = transition.state
        return .init(sequence: sequence, state: state, effects: transition.effects, journalRecords: transition.journalRecords.map { $0.withSequence(sequence) })
    }
}

let base = Date(timeIntervalSince1970: 1_800_000_000)
let encoder: JSONEncoder = {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .custom { date, encoder in
        var container = encoder.singleValueContainer()
        // Only a context's capture time stays a calendar date.
        if encoder.codingPath.last?.stringValue == "capturedAt" { try container.encode(ISO8601DateFormatter().string(from: date)) }
        else { try container.encode((date.timeIntervalSince(base) * 1e6).rounded() / 1e6) }
    }
    return encoder
}()
func object(_ value: some Encodable) -> Any { try! JSONSerialization.jsonObject(with: encoder.encode(value), options: [.fragmentsAllowed]) }

func cursorEvent(_ event: PickyVoiceInteractionEvent) -> (Date?, [String: Any]) {
    func make(_ name: String, _ fields: [String: Any?], _ now: Date? = nil) -> (Date?, [String: Any]) { (now, [name: fields.compactMapValues { $0 }]) }
    switch event {
    case .pttPressed(let id, let session): return make("pttPressed", ["inputID": id.uuidString, "targetSessionID": session])
    case .pttReleased(let id): return make("pttReleased", ["inputID": id.uuidString])
    case .sttPartial(let id, let text): return make("sttPartial", ["inputID": id.uuidString, "text": text])
    case .sttFinal(let id, let text, let now): return make("sttFinal", ["inputID": id.uuidString, "text": text], now)
    case .sttFailed(let id, let message): return make("sttFailed", ["inputID": id.uuidString, "message": message])
    case .loadingStarted(let id, let text, let session, let now, let visibility):
        return make("loadingStarted", ["inputID": id?.uuidString, "transcript": text, "targetSessionID": session, "promptBubbleVisibility": visibility == .hidden ? "hidden" : "visible"], now)
    case .agentReply(let text, let speaks, let speech, let timer, let id, let now):
        return make("agentReply", ["text": text, "shouldSpeak": speaks, "speechID": speech.uuidString, "timerID": timer.uuidString, "inputID": id?.uuidString], now)
    case .textReply(let text): return make("textReply", ["text": text])
    case .speechFinished(let id, let now): return make("speechFinished", ["speechID": id.uuidString], now)
    case .speechFailed(let id, let now): return make("speechFailed", ["speechID": id.uuidString], now)
    case .speechInterrupted(let id): return make("speechInterrupted", ["speechID": id?.uuidString])
    case .minimumDisplayTimerFired(let id, let now): return make("minimumDisplayTimerFired", ["timerID": id.uuidString], now)
    case .promptBubbleAutoHide: return make("promptBubbleAutoHide", [:])
    case .abort: return make("abort", [:])
    case .reset: return make("reset", [:])
    }
}

/// Follows each transition back to the state it started from: every way through a test becomes one list of steps.
func paths<S>(_ steps: [S], _ follows: (S, S) -> Bool) -> [[S]] {
    var parent = [Int?](repeating: nil, count: steps.count)
    for index in steps.indices { parent[index] = (0..<index).last { follows(steps[index], steps[$0]) } }
    let inner = Set(parent.compactMap { $0 })
    return steps.indices.filter { !inner.contains($0) }.map { leaf in
        var path: [S] = []
        var next: Int? = leaf
        while let index = next { path.insert(steps[index], at: 0); next = parent[index] }
        return path
    }
}

@main struct Capture {
    static func main() async {
        let code: CInt = await Testing.__swiftPMEntryPoint()
        writeCapture()
        exit(code)
    }
}

@MainActor func writeCapture() {
        var scenarios: [[String: Any]] = []
        let initial = object(PickyInteractionState()) as! NSDictionary
        for test in Set(Notes.shared.steps.map(\.test)).sorted() {
            for path in paths(Notes.shared.steps.filter { $0.test == test }, { $0.before == $1.after }) {
                let begin = object(path[0].before) as! [String: Any]
                let changed = begin.filter { field in !((initial[field.key] as? NSObject)?.isEqual(field.value) ?? false) }
                scenarios.append([
                    "test": test, "machine": "interaction", "initial": changed,
                    "steps": path.map { step -> [String: Any] in
                        let fresh = step.after.pendingAgentAnnotations.map(\.id).filter { id in !step.before.pendingAgentAnnotations.contains { $0.id == id } }
                        return [
                            "at": ((step.envelope.occurredAt.timeIntervalSince(base)) * 1e6).rounded() / 1e6, "id": step.envelope.id.uuidString,
                            "correlation": object(step.envelope.correlation), "event": object(step.envelope.event), "reveals": fresh.map(\.uuidString),
                        ]
                    },
                ])
            }
        }
        for test in Set(Notes.shared.cursorSteps.map(\.test)).sorted() {
            for path in paths(Notes.shared.cursorSteps.filter { $0.test == test }, { $0.before == $1.after }) {
                var at = 0.0
                scenarios.append(["test": test, "machine": "cursor", "initial": [String: Any](), "steps": path.map { step -> [String: Any] in
                    let (now, event) = cursorEvent(step.event)
                    if let now { at = (now.timeIntervalSince(base) * 1e6).rounded() / 1e6 }
                    return ["at": at, "event": event]
                }])
            }
        }
        let data = try! JSONSerialization.data(withJSONObject: scenarios, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        try! data.write(to: URL(fileURLWithPath: ProcessInfo.processInfo.environment["CAPTURE_FILE"]!))
    }
