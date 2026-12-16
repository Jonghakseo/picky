//
//  PickyDeviceControlProtocol.swift
//  Picky
//
//  Codable app-daemon device control models (docs/device-control-design.md 8.2 to 8.4).
//  They mirror the zod schemas in agentd/src/features/device-control/schema.ts and are
//  checked against the contract fixtures in contracts/protocol/.
//

import Foundation

/// Neutral ARIA-style role names; the executor maps AX and CDP roles onto them.
enum PickyDeviceControlRole: String, Codable, Equatable, CaseIterable, Sendable {
    case button, textbox, checkbox, combobox, link, menuitem, heading, dialog, sheet, window
    case statictext, radio, tab, cell, row, image, other
}

struct PickyDeviceControlSelector: Codable, nonisolated Equatable, Sendable {
    var app: String
    var window: String?
    var role: PickyDeviceControlRole?
    var name: String?
    var nameContains: String?
    var id: String?
    var index: Int?

    init(
        app: String,
        window: String? = nil,
        role: PickyDeviceControlRole? = nil,
        name: String? = nil,
        nameContains: String? = nil,
        id: String? = nil,
        index: Int? = nil
    ) {
        self.app = app
        self.window = window
        self.role = role
        self.name = name
        self.nameContains = nameContains
        self.id = id
        self.index = index
    }
}

/// `{ ref }` names an element a snapshot printed; the other form is a selector.
enum PickyDeviceControlTarget: Codable, nonisolated Equatable, Sendable {
    case ref(String)
    case selector(PickyDeviceControlSelector)

    private enum RefKeys: String, CodingKey { case ref }

    init(from decoder: Decoder) throws {
        let refContainer = try decoder.container(keyedBy: RefKeys.self)
        if let ref = try refContainer.decodeIfPresent(String.self, forKey: .ref) {
            self = .ref(ref)
        } else {
            self = .selector(try PickyDeviceControlSelector(from: decoder))
        }
    }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .ref(let ref):
            var container = encoder.container(keyedBy: RefKeys.self)
            try container.encode(ref, forKey: .ref)
        case .selector(let selector):
            try selector.encode(to: encoder)
        }
    }
}

enum PickyDeviceControlOp: String, Codable, Equatable, Sendable {
    case snapshot, read, waitFor = "wait_for", expect, click, set, type, key, menu, open, confirm, scroll, authorize, indicate
    case consentWatch = "consent_watch"
    /// A mouse event at a position: the fallback for what accessibility cannot reach.
    case pointer
    /// A picture of a window, saved to a file: the fallback for what the accessibility tree does not show.
    case screenshot
    /// Chooses `files` in the app's open Open panel and presses Open (design 8.13).
    case chooseFile = "choose_file"

    /// Operations that send something into another app. Everything else only looks; `authorize` only checks, and
    /// `indicate` only draws Picky's mark on the window another surface operated.
    var isInput: Bool {
        switch self {
        case .click, .set, .type, .key, .menu, .open, .scroll, .pointer, .chooseFile: true
        case .snapshot, .read, .waitFor, .expect, .confirm, .authorize, .indicate, .consentWatch, .screenshot: false
        }
    }

    /// Steps another Picky surface sends around its own action (`picky chrome`): checked and answered at once, with no
    /// engine and no run state (design 8.10, 8.11).
    var isSurfaceCheck: Bool { self == .authorize || self == .indicate || self == .consentWatch }
}

enum PickyDeviceControlClickAction: String, Codable, Equatable, Sendable {
    case press, open, confirm, showMenu = "show_menu"
    /// Shows the controls a row reveals only under the pointer, without moving one.
    case showAlternateUI = "show_alternate_ui"
}

enum PickyDeviceControlScrollDirection: String, Codable, Equatable, Sendable {
    case up, down, left, right
}

/// What a `pointer` step does at its point. `hover` is no longer offered (the engine cannot move a pointer in another
/// app with Picky's settings); it stays decodable so the executor can answer an old request with what to do instead.
enum PickyDeviceControlPointerGesture: String, Codable, Equatable, Sendable {
    case click, hover
    case doubleClick = "double_click"
    case rightClick = "right_click"
}

/// One step of the IR. A flat shape keeps the wire form identical to the TypeScript union:
/// the fields a given `op` uses are the only ones the daemon lets through.
struct PickyDeviceControlStep: Codable, nonisolated Equatable, Sendable {
    var op: PickyDeviceControlOp
    var app: String?
    var window: String?
    var query: String?
    var max: Int?
    var target: PickyDeviceControlTarget?
    var gone: Bool?
    var value: String?
    var checked: Bool?
    var action: PickyDeviceControlClickAction?
    var timeoutMs: Int?
    var optional: Bool?
    var text: String?
    var replace: Bool?
    var combo: String?
    var path: [String]?
    var label: String?
    var files: [String]?
    var direction: PickyDeviceControlScrollDirection?
    var amount: Int?
    /// `indicate`: the title of the tab the other surface acted on.
    var title: String?
    /// `indicate`: `title` is only the beginning of the tab's title (the Chrome engine cuts a long one).
    var titleCut: Bool?
    /// `consent_watch`: a `picky chrome` command may now connect to Chrome (true), or is done (false).
    var active: Bool?
    /// `snapshot`: each row also shows its place in the window (points from the window's top-left).
    var frames: Bool?
    /// `pointer`: points from the top-left of the window, or of the target element when there is one.
    var x: Double?
    var y: Double?
    var gesture: PickyDeviceControlPointerGesture?

    init(
        op: PickyDeviceControlOp,
        app: String? = nil,
        window: String? = nil,
        query: String? = nil,
        max: Int? = nil,
        target: PickyDeviceControlTarget? = nil,
        gone: Bool? = nil,
        value: String? = nil,
        checked: Bool? = nil,
        action: PickyDeviceControlClickAction? = nil,
        timeoutMs: Int? = nil,
        optional: Bool? = nil,
        text: String? = nil,
        replace: Bool? = nil,
        combo: String? = nil,
        path: [String]? = nil,
        label: String? = nil,
        files: [String]? = nil,
        direction: PickyDeviceControlScrollDirection? = nil,
        amount: Int? = nil,
        title: String? = nil,
        titleCut: Bool? = nil,
        active: Bool? = nil,
        frames: Bool? = nil,
        x: Double? = nil,
        y: Double? = nil,
        gesture: PickyDeviceControlPointerGesture? = nil
    ) {
        self.op = op
        self.app = app
        self.window = window
        self.query = query
        self.max = max
        self.target = target
        self.gone = gone
        self.value = value
        self.checked = checked
        self.action = action
        self.timeoutMs = timeoutMs
        self.optional = optional
        self.text = text
        self.replace = replace
        self.combo = combo
        self.path = path
        self.label = label
        self.files = files
        self.direction = direction
        self.amount = amount
        self.title = title
        self.titleCut = titleCut
        self.active = active
        self.frames = frames
        self.x = x
        self.y = y
        self.gesture = gesture
    }
}

struct PickyDeviceControlCaller: Codable, nonisolated Equatable, Sendable {
    enum Surface: String, Codable, Sendable { case cli, tool }
    enum Origin: String, Codable, Sendable { case desktop, remote, external }

    var surface: Surface
    var origin: Origin
    var sessionId: String?
    /// A Pickle's title when the daemon knows it. External callers send none; the app words them itself.
    var label: String?
    /// The caller session's task (agent run) number. The daemon stamps it; external callers have none.
    var turn: Int?
    /// External callers only: the Picky session the calling process runs under (a subagent a Pickle started), as the
    /// CLI read it from its environment. Unvalidated; the tag names it only when the app knows the session.
    var parentSessionId: String? = nil
}

struct PickyDeviceControlLimits: Codable, nonisolated Equatable, Sendable {
    var maxDurationMs: Int
}

/// The IR the executor receives (`deviceControlRequested.request`).
struct PickyDeviceControlRequest: Codable, nonisolated Equatable, Sendable {
    var version: Int
    var caller: PickyDeviceControlCaller
    var steps: [PickyDeviceControlStep]
    var limits: PickyDeviceControlLimits
}

/// `deviceControlRequested { requestId, request }`.
nonisolated struct PickyDeviceControlRequestedEvent: Decodable, Equatable, Sendable {
    let requestId: String
    let request: PickyDeviceControlRequest
}

enum PickyDeviceControlEffect: String, Codable, Equatable, Sendable {
    case confirmed, changed, unverifiable
    case suspectedNoop = "suspected_noop"
    case partial, refused, observed
}

enum PickyDeviceControlEvidence: String, Codable, Equatable, Sendable {
    case verifiedChange = "verified_change"
    case diffChange = "diff_change"
    case deliveryAccepted = "delivery_accepted"
    case requestRefused = "request_refused"
}

enum PickyDeviceControlNext: String, Codable, Equatable, Sendable {
    case none
    case observeBeforeRetry = "observe_before_retry"
    case correctRequest = "correct_request"
    case needsTakeover = "needs_takeover"
    case needsApproval = "needs_approval"
    case needsPermission = "needs_permission"
    case appUnavailable = "app_unavailable"
    case engineUnavailable = "engine_unavailable"
    case windowBusy = "window_busy"
    case userTookOver = "user_took_over"
    case cancelled
    case blockedTarget = "blocked_target"
    /// Device control is switched off in Picky settings.
    case turnedOff = "turned_off"
}

struct PickyDeviceControlStepResult: Codable, Equatable, Sendable {
    var index: Int
    var op: String
    var dispatched: Bool
    var effect: PickyDeviceControlEffect
    var evidence: PickyDeviceControlEvidence?
    var retrySafe: Bool
    var next: PickyDeviceControlNext?
    var elapsedMs: Int
    var detail: String?
    var snapshot: String?
    var value: String?
    /// The image file a `screenshot` step saved.
    var imagePath: String? = nil

    /// Whether the run may go on after this step (design 4.5).
    var allowsContinuing: Bool {
        switch effect {
        case .confirmed, .changed, .unverifiable, .observed: true
        case .suspectedNoop, .partial, .refused: false
        }
    }
}

struct PickyDeviceControlRunResult: Codable, Equatable, Sendable {
    enum Status: String, Codable, Sendable { case completed, stopped, refused }

    var status: Status
    var steps: [PickyDeviceControlStepResult]
    var snapshotRefs: [String]?

    /// A run that never started: one refused step that names why.
    static func refused(
        op: String = "run",
        next: PickyDeviceControlNext,
        detail: String,
        elapsedMs: Int = 0
    ) -> PickyDeviceControlRunResult {
        PickyDeviceControlRunResult(
            status: .refused,
            steps: [PickyDeviceControlStepResult(
                index: 0,
                op: op,
                dispatched: false,
                effect: .refused,
                evidence: .requestRefused,
                retrySafe: next == .needsApproval || next == .windowBusy || next == .appUnavailable,
                next: next,
                elapsedMs: elapsedMs,
                detail: detail
            )]
        )
    }

    func jsonValue() throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(self))
    }
}

extension PickyDeviceControlRunResult {
    /// The reply to the daemon must always carry a result: its CLI caller waits on it. If this result
    /// cannot be encoded, a refused one that says so goes out instead of an empty reply.
    func replyValue(encode: (PickyDeviceControlRunResult) throws -> JSONValue = { try $0.jsonValue() }) -> JSONValue {
        if let encoded = try? encode(self) { return encoded }
        var refused = PickyDeviceControlRunResult.refused(
            next: .appUnavailable,
            detail: "Picky could not report the result of this device control run. Check the app before trying again."
        )
        // The run may have acted before its result failed to encode, so a repeat is not known to be safe.
        refused.steps[0].retrySafe = false
        return (try? refused.jsonValue()) ?? .object([
            "status": .string("refused"),
            "steps": .array([.object([
                "index": .number(0), "op": .string("run"), "dispatched": .bool(false), "effect": .string("refused"),
                "evidence": .string("request_refused"), "retrySafe": .bool(false), "next": .string("app_unavailable"),
                "elapsedMs": .number(0),
            ])]),
        ])
    }
}

/// The daemon telling the app to stop showing or running something: `deviceControlCancelled` (it gave up on a run, so
/// the executor ends it) and `deviceControlTurnEnded` (the caller's turn ended, so its window stops waiting for the
/// next run, design 8.12).
enum PickyDeviceControlSignal: nonisolated Equatable, Sendable {
    case cancelled(requestID: String)
    case turnEnded(sessionID: String)
}

/// Decodes the device control events of the wire (`PickyEvent` calls this for each of their type names).
nonisolated enum PickyDeviceControlEventDecoding {
    private struct Cancelled: Decodable { let requestId: String }
    private struct TurnEnded: Decodable { let sessionId: String }

    static func decode(type: String, from decoder: Decoder) throws -> PickyEvent {
        if type == "deviceControlCancelled" { return .deviceControlSignal(.cancelled(requestID: try Cancelled(from: decoder).requestId)) }
        if type == "deviceControlTurnEnded" { return .deviceControlSignal(.turnEnded(sessionID: try TurnEnded(from: decoder).sessionId)) }
        return .deviceControlRequested(try PickyDeviceControlRequestedEvent(from: decoder))
    }
}

/// `mainQuestionAnswered { commandId, requestId, value }`: the daemon's answer to `askMainQuestion`.
/// `value` is the answer JSON exactly as clients send it to `answerMainExtensionUi`, or `{ "cancelled": true }`.
nonisolated struct PickyMainQuestionAnsweredEvent: Decodable, Equatable, Sendable {
    let commandId: String
    let requestId: String
    let value: JSONValue
}
