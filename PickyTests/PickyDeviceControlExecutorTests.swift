import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// The executor against a scripted engine: the real orchestration (approval, receipts, grading,
/// interruption, limits) with only Cua Driver replaced by a small fake app.
@MainActor
struct PickyDeviceControlExecutorTests {
    // MARK: Fakes

    /// One window of a fake app: a button that bumps a counter, a text field, a checkbox, and a
    /// static text that shows the counter. Cua's own rule is kept: a new read stales older tokens.
    final class FakeCuaWorld: PickyCuaDriverCalling {
        static let bundleID = "test.app.fixture"
        let pid = 4242
        let windowID = 77
        private(set) var calls: [(tool: String, args: [String: JSONValue])] = []
        private var snapshotCounter = 0
        var counter = 0
        var agree = false
        var name = ""
        /// Whether pressing the button changes anything the window shows.
        var buttonChangesWindow = true
        var duplicateButton = false
        /// An app that answers the open action the way KakaoTalk does: AXError -25205, free text, no code.
        var openActionUnsupported = false
        /// Chat-list rows: unnamed cells whose room name, count, and time are static texts inside them.
        var chatRows: [[String]] = []
        private(set) var pressedChatRow: Int?
        var gate: (() async -> Void)?
        var transportFailureOnTool: String?
        /// A second window of the same app, below the first in stacking order.
        var hasSecondWindow = false
        let secondWindowID = 78
        /// `launch_app` answers as Cua 0.74.1+ does when its launcher process (a copy of the engine) does not run.
        var launchHelperFails = false
        /// `invoke_menu` answers as Cua 0.76+ does for a background Save that reached the app but did not confirm.
        var saveIndeterminate = false
        /// When set, `invoke_menu` acts only for this window and refuses the others the way the engine does.
        var menuKeyWindowReport: (focused: Int?, main: Int?)?
        /// Runs after a call is recorded and before it answers; lets a test act "while" the call is in flight.
        var afterCall: ((String) -> Void)?
        /// A call to this tool never answers until `releaseHeld()`; the executor must be able to stop waiting for it.
        var holdTool: String?
        private var held: CheckedContinuation<Void, Never>?
        var holdIsActive: Bool { held != nil }
        func releaseHeld() { held?.resume(); held = nil }
        /// What a restarted engine process would change.
        var engineGeneration = 0
        private(set) var timeouts: [(tool: String, seconds: TimeInterval)] = []
        /// The engine lists the app under another process only (one with no window), as it did for Chrome on 2026-10-31.
        var engineListsOnlyOtherProcess = false
        let otherPID = 6262
        /// A window of the app's other process. Cua numbers each `list_windows` answer from 0 (0.39 on).
        var otherProcessWindowID: Int?
        /// The Attach button (row 6) opens a popup menu as a window of its own, as Telegram's attach menu is.
        var hasAttachButton = false
        /// The engine reports no position for the main window, in its list or its tree.
        var hidesWindowFrame = false
        var popupOpen = false
        let popupWindowID = 90
        private(set) var chosenPopupItem: String?
        /// The app answers the Attach press with -25204, as an app does while the menu it opened tracks the mouse.
        var attachAnswersBusy = false
        /// An alert of the app holds the keyboard: keys to the main window are refused naming it, as the engine does.
        var alertOpen = false
        let alertWindowID = 91
        /// An alert of an app in the background was at the normal level with no title (2026-12-16); in front, at 8.
        var alertLayer = 8
        /// The latest snapshot of each window: a read replaces only that window's tokens, as in Cua.
        private var latestSnapshot: [Int: String] = [:]
        /// Inputs are refused the way Cua 0.77 refuses a popup behind the user's window, unless `isInFront()` holds;
        /// with `refusesEvenInFront`, keys land only as real keys (`delivery_mode: "foreground"`).
        var refusesBehind = false
        /// The inputs `refusesBehind` refuses from behind.
        var behindRefusedTools: Set<String> = ["set_value", "type_text", "press_key", "hotkey", "click"]
        /// The screen is locked: Cua 0.77 then answers a window read with no tree and no snapshot (VM 2026-12-20).
        var screenLocked = false
        var refusesEvenInFront = false
        /// The refusal's effect; Cua says `indeterminate` for an input that went out but did not confirm.
        var refusalEffect = "refused"
        var isInFront: () -> Bool = { false }
        /// `bring_to_front`'s pid, as the engine would activate that app.
        var onBringToFront: ((Int) -> Void)?

        func count(_ tool: String) -> Int { calls.filter { $0.tool == tool }.count }

        func call(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult {
            calls.append((tool, arguments))
            timeouts.append((tool, timeout))
            afterCall?(tool)
            if tool == holdTool { await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in held = continuation } }
            if tool == "start_session", let gate { await gate() }
            if transportFailureOnTool == tool { throw PickyCuaDriverError.connectionFailed("gone") }
            if refusesBehind, behindRefusedTools.contains(tool),
               !isInFront() || (refusesEvenInFront && arguments["delivery_mode"] != .string("foreground")) {
                return PickyCuaToolResult(isError: true, text: "background_unavailable", structured: [
                    "code": .string("background_unavailable"), "effect": .string(refusalEffect), "reason": .string("popup_menu_would_raise_window"),
                ])
            }
            switch tool {
            case "bring_to_front":
                onBringToFront?(arguments["pid"]?.intValue ?? 0)
                return ok(["status": .string("ok")])
            case "start_session", "end_session":
                return ok([:])
            case "list_apps":
                return ok(["apps": .array([.object([
                    "bundle_id": .string(Self.bundleID), "name": .string("Fixture"),
                    "pid": .number(Double(engineListsOnlyOtherProcess ? otherPID : pid)), "running": .bool(true),
                ])])])
            case "list_windows" where arguments["pid"]?.intValue == otherPID:
                let listed = otherProcessWindowID.map { [windowRecord($0, title: "Other process window", zIndex: 0, pid: otherPID)] } ?? []
                return ok(["windows": .array(listed)])
            case "list_windows":
                // Cua's z_index grows toward the front: the second window is below the first.
                var listed: [JSONValue] = [windowRecord(windowID, title: "Fixture window", zIndex: 2)]
                if hasSecondWindow { listed.append(windowRecord(secondWindowID, title: "Second window", zIndex: 1)) }
                if popupOpen { listed.append(windowRecord(popupWindowID, title: "", zIndex: 3, layer: 101, size: CGSize(width: 180, height: 96))) }
                if alertOpen { listed.append(windowRecord(alertWindowID, title: "", zIndex: 4, layer: alertLayer, size: CGSize(width: 260, height: 160))) }
                return ok(["windows": .array(listed)])
            case "get_window_state" where arguments["window_id"]?.intValue == popupWindowID && arguments["include_accessibility_tree"] != .bool(false):
                guard popupOpen else { return refusal("window_id_not_found") }
                return windowState(popupWindowID, title: "", elements: [
                    element(0, "AXWindow", frame: [52, 130, 180, 96]),
                    element(1, "AXMenuItem", label: "Photo or Video", frame: [52, 134, 180, 28]),
                    element(2, "AXMenuItem", label: "File", frame: [52, 164, 180, 28]),
                ], markdown: "- [0] AXWindow\n  - [1] AXMenuItem \"Photo or Video\"\n  - [2] AXMenuItem \"File\"")
            case "get_window_state" where arguments["window_id"]?.intValue == alertWindowID && arguments["include_accessibility_tree"] != .bool(false):
                guard alertOpen else { return refusal("window_id_not_found") }
                return windowState(alertWindowID, title: "", elements: [
                    element(0, "AXWindow", frame: [90, 100, 260, 160]),
                    element(1, "AXButton", label: "OK", frame: [250, 220, 80, 24]),
                ], markdown: "- [0] AXWindow (alert)\n  - AXStaticText = \"Fixture cannot open files in Markdown format.\"\n  - [1] AXButton \"OK\"")
            case "click" where arguments["window_id"]?.intValue == popupWindowID:
                guard let row = tokenRow(arguments), popupOpen else { return refusal("stale_element_token") }
                chosenPopupItem = row == 1 ? "Photo or Video" : "File"
                popupOpen = false
                return ok(["effect": .string("unverifiable")])
            case "click" where arguments["window_id"]?.intValue == alertWindowID:
                guard tokenRow(arguments) == 1, alertOpen else { return refusal("stale_element_token") }
                alertOpen = false
                return ok(["effect": .string("unverifiable")])
            case "get_window_state" where arguments["include_accessibility_tree"] == .bool(false):
                return capture(arguments)
            case "get_window_state" where screenLocked:
                let window = arguments["window_id"]?.intValue ?? windowID
                return PickyCuaToolResult(isError: false, text: "window_id=\(window) pid=\(pid) elements=0 ui_tree_revision=1797721912853254", structured: [
                    "window_id": .number(Double(window)), "pid": .number(Double(pid)), "elements": .array([]), "degraded": .bool(true),
                    "degraded_reason": .string("screen_locked: window_id \(window) has no accessibility tree because the screen is locked or showing the screen saver."),
                ])
            case "get_window_state":
                return windowState(arguments["window_id"]?.intValue ?? windowID, title: "Fixture window", elements: elements, markdown: treeMarkdown)
            case "click" where arguments["x"] != nil:
                return pixelClick(arguments)
            case "move_cursor":
                hovered = arguments["x"].flatMap(\.doubleValue).map { CGPoint(x: $0, y: arguments["y"]?.doubleValue ?? -1) }
                return ok([:])
            case "click":
                return press(arguments)
            case "set_value":
                guard let row = tokenRow(arguments) else { return refusal("stale_element_token") }
                guard row == 2 else { return refusal("not_editable") }
                if case .string(let value)? = arguments["value"] { name = value }
                return ok(["effect": .string("confirmed")])
            case "type_text":
                guard let row = tokenRow(arguments) else { return refusal("stale_element_token") }
                guard row == 2 else { return refusal("not_editable") }
                if case .string(let text)? = arguments["text"] { name += text }
                return ok(["effect": .string("unverifiable")])
            case "invoke_menu":
                if let report = menuKeyWindowReport, report.focused != arguments["window_id"]?.intValue || report.main != report.focused {
                    return windowNotKey(requested: arguments["window_id"]?.intValue ?? 0, focused: report.focused, main: report.main)
                }
                if saveIndeterminate {
                    let text = "invoke_menu: File > Save is disabled, so the save was tried through Fixture's scripting interface, but it did not confirm (save_unconfirmed: x). The save request was sent and its outcome is unknown."
                    return PickyCuaToolResult(isError: true, text: text, structured: [
                        "status": .string("indeterminate"), "code": .string("save_indeterminate"), "effect": .string("indeterminate"), "retryable": .bool(false),
                    ])
                }
                counter += 1
                return ok(["effect": .string("unverifiable")])
            case "launch_app":
                if launchHelperFails {
                    return PickyCuaToolResult(isError: true, text: "Failed to launch \(Self.bundleID): launch helper failed: cannot start launch helper", structured: [
                        "error": .string("LAUNCH_HELPER_FAILED"), "retryable": .bool(false), "launch_state": .object(["requested": .bool(false)]),
                    ])
                }
                return ok(["pid": .number(Double(pid))])
            case "scroll":
                return ok(["effect": .string("unverifiable")])
            case "press_key", "hotkey":
                if alertOpen, arguments["window_id"]?.intValue != alertWindowID {
                    let reason = "window \(arguments["window_id"]?.intValue ?? 0) is not key (focused=Some(\(alertWindowID)), main=Some(\(windowID))). Answer that dialog with its own window_id via get_window_state, then retry press_key, or use delivery_mode:\"foreground\"."
                    return PickyCuaToolResult(isError: true, text: reason, structured: [
                        "code": .string("window_not_key"), "effect": .string("refused"), "reason": .string(reason),
                    ])
                }
                counter += 1
                return ok(["effect": .string("unverifiable")])
            default:
                return refusal("unknown_tool")
            }
        }

        private func windowRecord(_ id: Int, title: String, zIndex: Int, pid: Int? = nil, layer: Int = 0, size: CGSize? = nil) -> JSONValue {
            let size = size ?? windowSize
            let origin: (Double, Double) = id == popupWindowID ? (52, 130) : id == alertWindowID ? (90, 100) : (40, 80)
            var record: [String: JSONValue] = [
                "window_id": .number(Double(id)), "pid": .number(Double(pid ?? self.pid)), "title": .string(title),
                "is_on_screen": .bool(true), "layer": .number(Double(layer)), "z_index": .number(Double(zIndex)),
            ]
            if !(hidesWindowFrame && id == windowID) {
                record["bounds"] = .object(["x": .number(origin.0), "y": .number(origin.1), "width": .number(Double(size.width)), "height": .number(Double(size.height))])
            }
            return .object(record)
        }

        private func windowState(_ id: Int, title: String, elements: [JSONValue], markdown: String) -> PickyCuaToolResult {
            snapshotCounter += 1
            latestSnapshot[id] = snapshotID
            return ok([
                "snapshot_id": .string(snapshotID), "window_title": .string(title), "truncated": .bool(false),
                "elements": .array(elements), "tree_markdown": .string(markdown),
            ])
        }

        /// The engine's refusal when a menu is asked for a window that is not the app's key window.
        private func windowNotKey(requested: Int, focused: Int?, main: Int?) -> PickyCuaToolResult {
            func show(_ id: Int?) -> String { id.map { "Some(\($0))" } ?? "None" }
            let reason = "invoke_menu: requested window \(requested) is not the confirmed document menu context (focused=\(show(focused)), main=\(show(main))); no menu action was dispatched"
            return PickyCuaToolResult(isError: true, text: "Background input refused (window_not_key): \(reason)", structured: [
                "code": .string("window_not_key"), "effect": .string("refused"), "pid": .number(Double(pid)),
                "window_id": .number(Double(requested)), "reason": .string(reason),
            ])
        }

        private var snapshotID: String { String(format: "s%08x", snapshotCounter) }

        // MARK: Pixels, as the engine keeps them for one session's latest window picture

        /// The window's frame as `list_windows` and the tree give it; `windowMovedTo` changes only what pictures report.
        let windowFrame = CGRect(x: 40, y: 80, width: 360, height: 200)
        var capturedWindowSize: CGSize?
        /// The user resized the window: the window list, the tree, and pictures all report this size.
        var windowSizeOverride: CGSize?
        private var windowSize: CGSize { windowSizeOverride ?? windowFrame.size }
        /// The picture has no pixels: the engine could not capture the window.
        var captureUnavailable = false
        private var captureScale: CGFloat = 2
        private var captureCounter = 0
        private(set) var pixelClicks: [(x: Double, y: Double, count: Int, button: String?, captureID: String?)] = []
        private(set) var hovered: CGPoint?

        /// Without a size asked for, the picture is at the display's backing scale (2), as on a Retina display.
        private func capture(_ arguments: [String: JSONValue]) -> PickyCuaToolResult {
            guard !captureUnavailable else { return ok(["snapshot_id": .string(snapshotID)]) }
            let size = capturedWindowSize ?? windowSize
            captureScale = arguments["max_image_dimension"]?.doubleValue.map { CGFloat($0) / max(size.width, size.height) } ?? 2
            captureCounter += 1
            var answer: [String: JSONValue] = [
                "snapshot_id": .string(snapshotID), "capture_id": .string("capture_\(captureCounter)"),
                "screenshot_width": .number(Double(size.width * captureScale)), "screenshot_height": .number(Double(size.height * captureScale)),
                "window_bounds": .object(["x": .number(40), "y": .number(80), "width": .number(Double(size.width)), "height": .number(Double(size.height))]),
            ]
            if case .string(let path)? = arguments["screenshot_out_file"] {
                FileManager.default.createFile(atPath: path, contents: Data("png".utf8))
                answer["screenshot_file_path"] = .string(path)
            }
            return ok(answer)
        }

        /// A left click on the Increment button's pixels bumps the counter, like a press.
        private func pixelClick(_ arguments: [String: JSONValue]) -> PickyCuaToolResult {
            let x = arguments["x"]?.doubleValue ?? -1, y = arguments["y"]?.doubleValue ?? -1
            let count = arguments["count"]?.intValue ?? 1
            pixelClicks.append((x, y, count, arguments["button"]?.stringValue, arguments["capture_id"]?.stringValue))
            let point = CGPoint(x: windowFrame.minX + x / captureScale, y: windowFrame.minY + y / captureScale)
            if arguments["button"] == nil, CGRect(x: 51, y: 100, width: 83, height: 22).contains(point) { counter += count }
            return ok(["effect": .string("unverifiable")])
        }

        /// The row a token names, or nil when it is malformed or from an older read.
        private func tokenRow(_ arguments: [String: JSONValue]) -> Int? {
            guard case .string(let token)? = arguments["element_token"] else { return nil }
            let parts = token.split(separator: ":")
            let window = arguments["window_id"]?.intValue ?? windowID
            guard parts.count == 2, String(parts[0]) == latestSnapshot[window] else { return nil }
            return Int(parts[1])
        }

        private func press(_ arguments: [String: JSONValue]) -> PickyCuaToolResult {
            guard let row = tokenRow(arguments) else { return refusal("stale_element_token") }
            if openActionUnsupported, arguments["action"] == .string("open") {
                return PickyCuaToolResult(isError: true, text: "AXOpen returned -25205 for element [\(row)]; background delivery will not improvise a pointer fallback", structured: [:])
            }
            switch row {
            case 6 where hasAttachButton:
                popupOpen.toggle()
                if attachAnswersBusy { return PickyCuaToolResult(isError: true, text: "AX action failed: AXUIElementPerformAction(AXPress) returned -25204", structured: [:]) }
            case 1, 5:
                if buttonChangesWindow { counter += 1 }
            case 3:
                agree.toggle()
            case 10...:
                pressedChatRow = row
                counter += 1
            default:
                return refusal("not_pressable")
            }
            return ok(["effect": .string("unverifiable")])
        }

        private var elements: [JSONValue] {
            var rows: [JSONValue] = [
                element(0, "AXWindow", label: "Fixture window", frame: hidesWindowFrame ? [] : [40, 80, Double(windowSize.width), Double(windowSize.height)]),
                element(1, "AXButton", label: "Increment", frame: [51, 100, 83, 22]),
                element(2, "AXTextField", label: "Name", value: name, frame: [51, 130, 300, 23]),
                element(3, "AXCheckBox", label: "Agree", value: agree ? "1" : "0", frame: [51, 160, 62, 18]),
            ]
            if duplicateButton { rows.append(element(5, "AXButton", label: "Increment", frame: [200, 100, 83, 22])) }
            if hasAttachButton { rows.append(element(6, "AXButton", label: "Attach", frame: [51, 250, 60, 22])) }
            for index in chatRows.indices { rows.append(element(10 + index, "AXCell", frame: [40, 200 + Double(index) * 30, 360, 28])) }
            return rows
        }

        /// Like the real engine, static text gets no row number: the counter is only in the tree text.
        private var treeMarkdown: String {
            var lines = [
                "- [0] AXWindow \"Fixture window\" [actions=[raise]]",
                "  - [1] AXButton \"Increment\" [actions=[press]]",
                "  - [2] AXTextField \"Name\" = \"\(name)\"",
                "  - [3] AXCheckBox \"Agree\" = \"\(agree ? "1" : "0")\" [actions=[press]]",
                "  - AXStaticText = \"count=\(counter)\"",
            ]
            if duplicateButton { lines.append("  - [5] AXButton \"Increment\" [actions=[press]]") }
            if hasAttachButton { lines.append("  - [6] AXButton \"Attach\" [actions=[press]]") }
            for (index, texts) in chatRows.enumerated() {
                lines.append("  - [\(10 + index)] AXCell [actions=[press]]")
                lines.append(contentsOf: texts.map { "    - AXStaticText = \"\($0)\"" })
            }
            return lines.joined(separator: "\n")
        }

        private func element(_ row: Int, _ role: String, label: String? = nil, value: String? = nil, frame: [Double]) -> JSONValue {
            var object: [String: JSONValue] = [
                "element_index": .number(Double(row)), "role": .string(role), "enabled": .bool(true),
                "actions": .array([.string("AXPress")]),
            ]
            if frame.count == 4 {
                object["frame"] = .object(["x": .number(frame[0]), "y": .number(frame[1]), "w": .number(frame[2]), "h": .number(frame[3])])
            }
            if let label { object["label"] = .string(label) }
            if let value { object["value"] = .string(value) }
            return .object(object)
        }

        private func ok(_ structured: [String: JSONValue]) -> PickyCuaToolResult {
            PickyCuaToolResult(isError: false, text: "", structured: structured)
        }

        private func refusal(_ code: String) -> PickyCuaToolResult {
            PickyCuaToolResult(isError: true, text: code, structured: [
                "status": .string("refused"), "refusal": .object(["code": .string(code), "message": .string(code)]),
            ])
        }
    }

    final class FakeApprover: PickyDeviceControlApproving {
        var decision: PickyDeviceControlApprovalDecision = .allowOnce
        var allow: Bool {
            get { decision.isAllow }
            set { decision = newValue ? .allowOnce : .deny }
        }
        var onAsk: (() -> Void)?
        /// The question stays open until `cancelPending()`, like a panel the user has not answered.
        var holdsUntilCancelled = false
        private var open: CheckedContinuation<PickyDeviceControlApprovalDecision, Never>?
        private(set) var requests: [PickyDeviceControlApprovalRequest] = []
        private(set) var cancelCount = 0
        var isAsking: Bool { open != nil }
        func requestApproval(_ request: PickyDeviceControlApprovalRequest) async -> PickyDeviceControlApprovalDecision {
            requests.append(request)
            onAsk?()
            if holdsUntilCancelled { return await withCheckedContinuation { open = $0 } }
            return decision
        }
        func cancelPending() {
            cancelCount += 1
            open?.resume(returning: .deny)
            open = nil
        }
    }

    final class FakePresenter: PickyDeviceControlPresenting {
        private(set) var started: [PickyDeviceControlCaller] = []
        private(set) var progress: [String?] = []
        private(set) var approaches: [PickyDeviceControlMascotTarget] = []
        private(set) var stepResults: [Bool] = []
        private(set) var endCount = 0
        /// Whether each ended run left its marks waiting for the caller's next run (design 8.12).
        private(set) var awaitedNextRun: [Bool] = []
        private(set) var turnsEnded: [String] = []
        /// Runs when the mascot is sent, before the step's action; lets a test see what the engine had received by then.
        var onApproach: ((PickyDeviceControlMascotTarget) -> Void)?
        /// The approach never lands until its task is cancelled.
        var holdsApproach = false
        func runStarted(caller: PickyDeviceControlCaller) { started.append(caller) }
        var onStepStarted: (() -> Void)?
        var onStepEnded: (() -> Void)?
        func stepStarted(appName: String?) { progress.append(appName); onStepStarted?() }
        func approach(_ target: PickyDeviceControlMascotTarget) async {
            approaches.append(target)
            onApproach?(target)
            while holdsApproach, !Task.isCancelled { await Task.yield() }
        }
        func stepEnded(succeeded: Bool) { stepResults.append(succeeded); onStepEnded?() }
        func runEnded(awaitsNextRun: Bool) { endCount += 1; awaitedNextRun.append(awaitsNextRun) }
        func callerTurnEnded(sessionID: String) { turnsEnded.append(sessionID) }
        /// Windows marked as operated, in order, with the caller each mark names.
        private(set) var operated: [(windowID: Int, caller: PickyDeviceControlCaller)] = []
        private(set) var tabs: [(bundleID: String, appName: String?, pageTitle: String, titleIsCut: Bool, caller: PickyDeviceControlCaller)] = []
        func operating(windowID: Int, caller: PickyDeviceControlCaller) { operated.append((windowID, caller)) }
        func tabOperated(bundleID: String, appName: String?, pageTitle: String, titleIsCut: Bool, caller: PickyDeviceControlCaller) {
            tabs.append((bundleID, appName, pageTitle, titleIsCut, caller))
        }
    }

    final class FakeIntervention: PickyDeviceControlIntervening {
        var interruption: PickyDeviceControlInterruption?
        var hardwareInputCount = 0
        private(set) var begins = 0
        private(set) var ends = 0
        private(set) var watchedPIDs: Set<Int> = []
        func begin() { begins += 1; interruption = nil }
        func end() { ends += 1 }
        func watch(pids: Set<Int>, frames: [CGRect]) { watchedPIDs = pids }
    }

    /// Who is in front, and every app Picky brought back.
    final class FakeFront {
        var app: PickyDeviceControlFrontRestorePolicy.App?
        private(set) var activations: [PickyDeviceControlFrontRestorePolicy.App] = []
        func activate(_ app: PickyDeviceControlFrontRestorePolicy.App) { activations.append(app); self.app = app }
    }

    final class RunningBox {
        var pids: [String: [Int]] = [:]
        /// The name macOS shows for a running app, by bundle id.
        var names: [String: String] = [:]
        /// macOS's window list, front first.
        var frontToBack: [Int] = []
        /// Each app's frontmost window on screen, by pid.
        var frontWindows: [Int: Int] = [:]
    }

    final class FakeConsentWatcher: PickyChromeConsentWatching {
        var signals: [(active: Bool, sessionId: String?)] = []
        func setWatching(_ active: Bool, caller: PickyDeviceControlCaller) { signals.append((active, caller.sessionId)) }
    }

    final class SettingsBox {
        var value = PickyDeviceControlUserSettings()
    }

    final class FakeClock {
        var seconds: TimeInterval = 1000
    }

    /// What macOS says about the user. By default they just used the Mac.
    final class FakePresence: PickyMacPresenceSource {
        var now: () -> TimeInterval = { 0 }
        /// When the HID system last saw an event, on the executor's clock; nil reads as just now.
        var lastHardwareEventAt: TimeInterval?
        var hidden = false
        var holders: [PickyMacDisplayHolder] = []
        func hardwareIdleSeconds() -> TimeInterval { lastHardwareEventAt.map { max(0, now() - $0) } ?? 0 }
        func screenIsHidden() -> Bool { hidden }
        func displayAwakeHolders() -> [PickyMacDisplayHolder] { holders }
    }

    @MainActor struct Harness {
        let world = FakeCuaWorld()
        let approver = FakeApprover()
        let presenter = FakePresenter()
        let intervention = FakeIntervention()
        let consentWatcher = FakeConsentWatcher()
        let front = FakeFront()
        let clock = FakeClock()
        let presence = FakePresence()
        /// The record of Picky's own input, which the phone push answer reads too.
        let userActivity = PickyMacUserActivity()
        /// What macOS reports as running, by bundle id.
        let running = RunningBox()
        var trusted = true
        var engineAvailable = true
        var guideActive = false
        let settingsBox = SettingsBox()
        /// Where this harness's `screenshot` steps save pictures.
        let screenshotDirectory = FileManager.default.temporaryDirectory.appendingPathComponent("picky-device-tests-\(UUID().uuidString)", isDirectory: true)
        /// Changing it mid-test reaches an executor already made, like the user editing Settings between runs.
        var userSettings: PickyDeviceControlUserSettings {
            get { settingsBox.value }
            nonmutating set { settingsBox.value = newValue }
        }

        func makeExecutor(
            chooseInOpenPanel: @escaping (PickyOpenPanelRequest) async -> PickyDeviceControlOpenPanel.Outcome = { _ in .noPanel }
        ) -> PickyDeviceControlExecutor {
            let clock = self.clock
            let front = self.front
            presence.now = { clock.seconds }
            return PickyDeviceControlExecutor(
                engine: world, approver: approver, presenter: presenter, intervention: intervention,
                consentWatcher: consentWatcher,
                configuration: .init(pickyBundleID: "com.example.picky", screenshotDirectory: screenshotDirectory),
                isAccessibilityTrusted: { [trusted] in trusted },
                isEngineAvailable: { [engineAvailable] in engineAvailable },
                isGuideActive: { [guideActive] in guideActive },
                userSettings: PickyDeviceControlSettingsAccess(read: { [settingsBox] in settingsBox.value }),
                now: { clock.seconds },
                frontApplication: { front.app },
                mainWindowTitle: { _ in nil },
                runningPIDs: { [running] bundleID in running.pids[bundleID] ?? [] },
                windowStackOrder: { [running] in running.frontToBack },
                runningAppName: { [running] bundleID in running.names[bundleID] },
                activateApplication: { front.activate($0) },
                frontWindowID: { [running] pid in running.frontWindows[pid] },
                sleep: { clock.seconds += TimeInterval($0.components.seconds) + TimeInterval($0.components.attoseconds) / 1e18 },
                chooseInOpenPanel: chooseInOpenPanel,
                presence: presence,
                userActivity: userActivity
            )
        }
    }

    private func request(
        _ steps: [PickyDeviceControlStep], maxDurationMs: Int = 60_000, sessionId: String? = "pickle-1", turn: Int? = nil,
        origin: PickyDeviceControlCaller.Origin? = nil
    ) -> PickyDeviceControlRequest {
        PickyDeviceControlRequest(
            version: 1,
            caller: .init(
                surface: .cli, origin: origin ?? (sessionId == nil ? .external : .desktop), sessionId: sessionId,
                label: "Release notes", turn: turn
            ),
            steps: steps,
            limits: .init(maxDurationMs: maxDurationMs)
        )
    }

    private func button(_ name: String = "Increment", index: Int? = nil) -> PickyDeviceControlTarget {
        .selector(.init(app: FakeCuaWorld.bundleID, role: .button, name: name, index: index))
    }

    private var snapshotStep: PickyDeviceControlStep { .init(op: .snapshot, app: FakeCuaWorld.bundleID) }

    // MARK: Observation

    @Test func aSnapshotPrintsRefsAndNeverAsks() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([snapshotStep]))
        #expect(result.status == .completed)
        let step = try #require(result.steps.first)
        #expect(step.effect == .observed && step.dispatched == false)
        let text = try #require(step.snapshot)
        #expect(text.contains("button \"Increment\""))
        #expect(text.contains("textbox \"Name\""))
        #expect(text.contains("checkbox \"Agree\" [unchecked]"))
        #expect(text.range(of: #"w77:s[0-9a-f]{8}:1 button"#, options: .regularExpression) != nil)
        #expect(h.approver.requests.isEmpty)
        #expect(h.intervention.watchedPIDs == [h.world.pid])
        #expect(h.presenter.endCount == 1 && h.intervention.begins == 1 && h.intervention.ends == 1)
    }

    @Test func readReturnsTheValueAndExpectStopsWithTheSnapshotWhenItDiffers() async throws {
        let h = Harness()
        h.world.name = "Ada"
        let nameBox = PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .textbox, name: "Name"))
        let read = await h.makeExecutor().run(request([.init(op: .read, target: nameBox)]))
        #expect(read.steps.first?.value == "Ada")

        let expect = await h.makeExecutor().run(request([.init(op: .expect, target: nameBox, value: "Grace"), snapshotStep]))
        #expect(expect.status == .stopped)
        #expect(expect.steps.count == 1)
        // A run that stopped short does not keep the window waiting for another.
        #expect(h.presenter.awaitedNextRun.last == false)
        #expect(expect.steps[0].effect == .refused && expect.steps[0].next == .observeBeforeRetry)
        #expect(expect.steps[0].snapshot?.contains("textbox") == true)
    }

    // MARK: Input

    @Test func aClickRunsWithoutAskingThenReportsTheChangeItCausedAndSendsTheMascotToTheTarget() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([
            snapshotStep, .init(op: .click, target: button()), .init(op: .click, target: button()),
        ]))
        #expect(result.status == .completed)
        #expect(h.approver.requests.isEmpty)
        #expect(h.world.counter == 2)
        let click = result.steps[1]
        #expect(click.dispatched && click.effect == .changed && click.evidence == .diffChange && click.retrySafe == false)
        #expect(h.presenter.approaches.count == 2)
        #expect(h.presenter.approaches.first == PickyDeviceControlMascotTarget(
            element: CGRect(x: 51, y: 100, width: 83, height: 22),
            window: CGRect(x: 40, y: 80, width: 360, height: 200),
            windowID: h.world.windowID
        ))
        #expect(h.presenter.progress.count == 3)
        #expect(h.presenter.progress.last == "Fixture")
        // Every click used the token of the newest read, never a stale one.
        #expect(h.world.calls.filter { $0.tool == "click" }.count == 2)
    }

    // MARK: Mascot

    @Test func theMascotIsSentBeforeTheActionAndEachStepReportsHowItWent() async throws {
        let h = Harness()
        var clicksWhenTheMascotWasSent: [Int] = []
        let world = h.world
        h.presenter.onApproach = { _ in clicksWhenTheMascotWasSent.append(world.count("click")) }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), .init(op: .click, target: button())]))
        #expect(result.status == .completed)
        #expect(clicksWhenTheMascotWasSent == [0, 1])
        #expect(h.presenter.stepResults == [true, true])
    }

    @Test func aStepThatChangedNothingOrWasRefusedEndsAsAFailure() async throws {
        let noop = Harness()
        noop.world.buttonChangesWindow = false
        _ = await noop.makeExecutor().run(request([.init(op: .click, target: button())]))
        #expect(noop.presenter.stepResults == [false])

        // Pressing a text field is something the engine refuses.
        let refused = Harness()
        let field = PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .textbox, name: "Name"))
        let result = await refused.makeExecutor().run(request([.init(op: .click, target: field)]))
        #expect(result.steps[0].effect == .refused)
        #expect(refused.presenter.stepResults == [false])
        #expect(refused.presenter.approaches.count == 1)
    }

    @Test func keyAndMenuStepsSendTheMascotToTheWindowNotToAnElement() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([
            .init(op: .key, app: FakeCuaWorld.bundleID, combo: "cmd+s"), menuStep(),
        ]))
        #expect(result.status == .completed)
        let window = CGRect(x: 40, y: 80, width: 360, height: 200)
        let expected = PickyDeviceControlMascotTarget(element: nil, window: window, windowID: h.world.windowID)
        #expect(h.presenter.approaches == [expected, expected])
    }

    @Test func cancellingWhileTheMascotIsOnItsWayStopsTheStepBeforeAnythingIsSent() async throws {
        let h = Harness()
        h.presenter.holdsApproach = true
        let executor = h.makeExecutor()
        let run = Task { await executor.run(request([.init(op: .click, target: button())])) }
        while h.presenter.approaches.isEmpty { await Task.yield() }

        executor.cancel()
        let result = await run.value

        #expect(result.status == .stopped)
        #expect(result.steps[0].next == .cancelled && result.steps[0].dispatched == false)
        #expect(h.world.count("click") == 0)
        #expect(h.presenter.stepResults == [false])
    }

    @Test func aClickThatChangesNothingStopsTheRunAsSuspectedNoop() async throws {
        let h = Harness()
        h.world.buttonChangesWindow = false
        let clock = h.clock
        var clickedAt: TimeInterval?
        var lastReadAt: TimeInterval?
        h.world.afterCall = { tool in
            if tool == "click" { clickedAt = clock.seconds }
            if tool == "get_window_state" { lastReadAt = clock.seconds }
        }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        // The verdict comes from a read that began after the window was watched for 350 ms.
        #expect(try #require(lastReadAt) - #require(clickedAt) >= 0.35)
        #expect(result.status == .stopped)
        #expect(result.steps.count == 1)
        let step = result.steps[0]
        #expect(step.effect == .suspectedNoop && step.dispatched && step.next == .observeBeforeRetry && step.retrySafe == false)
        #expect(step.snapshot?.contains("Increment") == true)
    }

    @Test func aChangeThatShowsAMomentAfterTheClickIsSeenWithoutWaitingOutTheWatch() async throws {
        let h = Harness()
        h.world.buttonChangesWindow = false
        let clock = h.clock
        let world = h.world
        var clickedAt: TimeInterval?
        var readsAfterClick = 0
        var changeSeenAt: TimeInterval?
        // The app shows the new count only on the second read after the click, as a slow app would.
        world.afterCall = { tool in
            if tool == "click" { clickedAt = clock.seconds }
            guard tool == "get_window_state", clickedAt != nil else { return }
            readsAfterClick += 1
            if readsAfterClick == 2 { world.counter += 1; changeSeenAt = clock.seconds }
        }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button())]))
        #expect(result.status == .completed)
        #expect(result.steps[0].effect == .changed && result.steps[0].dispatched)
        #expect(try #require(changeSeenAt) - #require(clickedAt) < 0.35)
    }

    @Test func aRefIsGoodUntilAnInputInItsWindowAndStaleAfter() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let first = await executor.run(request([snapshotStep]))
        let text = try #require(first.steps.first?.snapshot)
        let ref = try #require(text.split(separator: "\n").first { $0.contains("button \"Increment\"") }?.split(separator: " ").first.map(String.init))

        // A later run may use the ref: it is a receipt, not a session.
        let clicked = await executor.run(request([.init(op: .click, target: .ref(ref))]))
        #expect(clicked.steps.first?.effect == .changed)
        #expect(h.world.counter == 1)

        // The click ended that window's refs.
        let again = await executor.run(request([.init(op: .click, target: .ref(ref))]))
        #expect(again.status == .stopped)
        #expect(again.steps[0].effect == .refused && again.steps[0].next == .observeBeforeRetry && again.steps[0].dispatched == false)
        #expect(h.world.counter == 1)

        let unknown = await executor.run(request([.init(op: .click, target: .ref("w77:s0000ffff:1"))]))
        #expect(unknown.steps[0].next == .correctRequest)
    }

    @Test func aRefAndAnObservationInBetweenKeepWorkingBecauseOnlyInputsEndReceipts() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let first = await executor.run(request([snapshotStep]))
        let line = try #require(first.steps.first?.snapshot?.split(separator: "\n").first { $0.contains("textbox \"Name\"") })
        let ref = String(line.split(separator: " ")[0])
        // Another snapshot (which stales Cua's token) must not end the ref.
        _ = await executor.run(request([snapshotStep]))
        let read = await executor.run(request([.init(op: .read, target: .ref(ref))]))
        #expect(read.steps.first?.effect == .observed)
    }

    @Test func settingACheckboxToItsCurrentStateSendsNothingAndTheOtherStateClicksAndVerifies() async throws {
        let h = Harness()
        h.world.agree = true
        let target = PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .checkbox, name: "Agree"))
        let noop = await h.makeExecutor().run(request([.init(op: .set, target: target, checked: true)]))
        #expect(noop.steps[0].effect == .confirmed && noop.steps[0].dispatched == false)
        #expect(h.world.count("click") == 0)
        #expect(h.approver.requests.isEmpty)

        let toggled = await h.makeExecutor().run(request([.init(op: .set, target: target, checked: false)]))
        #expect(toggled.steps[0].effect == .confirmed && toggled.steps[0].evidence == .verifiedChange)
        #expect(h.world.agree == false && h.world.count("click") == 1)
    }

    @Test func settingAValueIsConfirmedByRereadingIt() async throws {
        let h = Harness()
        let nameBox = PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .textbox, name: "Name"))
        let result = await h.makeExecutor().run(request([
            .init(op: .set, target: nameBox, value: "홍길동"), .init(op: .read, target: nameBox),
        ]))
        #expect(result.status == .completed)
        #expect(result.steps[0].effect == .confirmed && result.steps[0].retrySafe == true)
        #expect(result.steps[1].value == "홍길동")
    }

    @Test func typingWithoutReplaceAppendsAndIsNotRetrySafe() async throws {
        let h = Harness()
        h.world.name = "Ada"
        let nameBox = PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .textbox, name: "Name"))
        let result = await h.makeExecutor().run(request([.init(op: .type, target: nameBox, text: " Lovelace")]))
        #expect(h.world.name == "Ada Lovelace")
        #expect(result.steps[0].effect == .changed && result.steps[0].retrySafe == false)
    }

    @Test func aKeyAndAMenuCommandThatShowNoChangeAreUnverifiableNotNoops() async throws {
        let h = Harness()
        // The grading rule is in the policy tests; this checks the wiring and the key mapping.
        let result = await h.makeExecutor().run(request([
            .init(op: .key, app: FakeCuaWorld.bundleID, combo: "cmd+s"),
            .init(op: .key, app: FakeCuaWorld.bundleID, combo: "enter"),
            .init(op: .menu, app: FakeCuaWorld.bundleID, path: ["File", "Save"]),
        ]))
        #expect(result.steps.count == 3)
        #expect(h.world.calls.first { $0.tool == "hotkey" }?.args["keys"] == .array([.string("cmd"), .string("s")]))
        #expect(h.world.calls.first { $0.tool == "press_key" }?.args["key"] == .string("return"))
        #expect(h.world.calls.first { $0.tool == "invoke_menu" }?.args["path"] == .array([.string("File"), .string("Save")]))
        #expect(h.approver.requests.isEmpty)
    }

    // MARK: Selectors

    @Test func twoMatchingElementsAreRefusedWithCandidatesUnlessIndexPicksOne() async throws {
        let h = Harness()
        h.world.duplicateButton = true
        let refused = await h.makeExecutor().run(request([.init(op: .click, target: button())]))
        #expect(refused.steps[0].effect == .refused && refused.steps[0].next == .correctRequest)
        #expect(refused.steps[0].detail?.contains("2. button \"Increment\"") == true)
        #expect(h.world.count("click") == 0)
        #expect(h.approver.requests.isEmpty)

        let picked = await h.makeExecutor().run(request([.init(op: .click, target: button(index: 2))]))
        #expect(picked.status == .completed)
        #expect(h.world.count("click") == 1)
    }

    @Test func aMissingTargetWaitsOutItsTimeoutThenRefusesWithTheLastSnapshotAndOptionalSkips() async throws {
        let h = Harness()
        let missing = PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .button, name: "Nope"))
        let before = h.clock.seconds
        let refused = await h.makeExecutor().run(request([.init(op: .click, target: missing, timeoutMs: 1500)]))
        #expect(refused.steps[0].effect == .refused && refused.steps[0].next == .observeBeforeRetry)
        #expect(refused.steps[0].snapshot?.contains("Increment") == true)
        #expect(h.clock.seconds - before >= 1.5)

        let skipped = await h.makeExecutor().run(request([
            .init(op: .click, target: missing, timeoutMs: 600, optional: true), snapshotStep,
        ]))
        #expect(skipped.status == .completed)
        #expect(skipped.steps.count == 2)
        #expect(skipped.steps[0].effect == .unverifiable && skipped.steps[0].dispatched == false)
    }

    @Test func waitForSucceedsWhenTheTargetAppearsAfterAnInput() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([
            .init(op: .click, target: button()),
            .init(op: .waitFor, target: .selector(.init(app: FakeCuaWorld.bundleID, role: .statictext, name: "count=1")), timeoutMs: 2000),
            .init(op: .waitFor, target: .selector(.init(app: FakeCuaWorld.bundleID, role: .statictext, name: "count=0")), gone: true, timeoutMs: 2000),
        ]))
        #expect(result.status == .completed)
        #expect(result.steps.map(\.effect) == [.changed, .observed, .observed])
    }

    @Test func aRowNamedOnlyByTheTextsInsideItCanBeToldApartAndClicked() async throws {
        let h = Harness()
        h.world.chatRows = [["도연누나, 은미누나, 은지누나", "4", "오후 4:58"], ["민수", "오후 3:10"], ["도연누나 방", "어제"]]
        let cell = { (part: String) in PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .cell, nameContains: part)) }

        let listed = await h.makeExecutor().run(request([snapshotStep]))
        let text = try #require(listed.steps.first?.snapshot)
        #expect(text.contains("cell \"민수 · 오후 3:10\""))
        #expect(text.contains("cell \"도연누나, 은미누나, 은지누나 · 4 · 오후 4:58\""))

        let ambiguous = await h.makeExecutor().run(request([.init(op: .click, target: cell("도연누나"))]))
        #expect(ambiguous.steps[0].next == .correctRequest)
        #expect(ambiguous.steps[0].detail?.contains("1. cell \"도연누나, 은미누나, 은지누나 · 4 · 오후 4:58\"") == true)
        #expect(ambiguous.steps[0].detail?.contains("2. cell \"도연누나 방 · 어제\"") == true)
        #expect(h.world.count("click") == 0)

        let unique = await h.makeExecutor().run(request([.init(op: .click, target: cell("민수"))]))
        #expect(unique.status == .completed)
        #expect(h.world.pressedChatRow == 11)
    }

    @Test func aRunThatEndsOnAnInputShowsTheWindowItLeftWithoutAnotherRead() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([
            .init(op: .click, target: button()), .init(op: .key, app: FakeCuaWorld.bundleID, combo: "enter"),
        ]))
        #expect(result.status == .completed)
        #expect(result.steps[0].snapshot == nil)
        let last = try #require(result.steps[1].snapshot)
        #expect(last.contains("button \"Increment\"") && last.contains("count=2"))
        // Lookup, the click's re-read, the key's own look, and the key's re-read: nothing extra for the output.
        #expect(h.world.count("get_window_state") == 4)

        let observed = await Harness().makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(observed.steps[0].snapshot == nil)
        #expect(observed.steps[1].snapshot?.contains("count=1") == true)
    }

    // MARK: Gates

    @Test func blockedAppsRefuseTheWholeRunBeforeAnythingHappens() async throws {
        let h = Harness()
        for bundleID in ["com.apple.Terminal", "com.1password.1password", "com.example.picky"] {
            let result = await h.makeExecutor().run(request([
                snapshotStep, .init(op: .snapshot, app: bundleID),
            ]))
            #expect(result.status == .refused, "\(bundleID)")
            #expect(result.steps[0].next == .blockedTarget && result.steps[0].index == 1)
        }
        #expect(h.world.calls.isEmpty)
        let viaSelector = await h.makeExecutor().run(request([.init(op: .click, target: .selector(.init(app: "com.apple.Terminal", name: "x")))]))
        #expect(viaSelector.status == .refused && viaSelector.steps[0].next == .blockedTarget)
    }

    // MARK: Settings and per-task approval

    private var click: PickyDeviceControlStep { .init(op: .click, target: button()) }

    @Test func whenDeviceControlIsTurnedOffEveryRunIsRefusedWithoutAsking() async throws {
        let h = Harness()
        h.userSettings = .init(isEnabled: false)
        let result = await h.makeExecutor().run(request([snapshotStep, click]))
        #expect(result.status == .refused && result.steps.count == 1)
        #expect(result.steps[0].effect == .refused && result.steps[0].next == .turnedOff)
        #expect(result.steps[0].detail == "Device control is turned off in Picky settings.")
        #expect(h.approver.requests.isEmpty && h.world.calls.isEmpty)
    }

    @Test func anAppTheUserBlockedIsRefusedEvenForLookingAndTheFixedListStillApplies() async throws {
        let h = Harness()
        h.userSettings = .init(blockedBundleIDs: [FakeCuaWorld.bundleID])
        let looking = await h.makeExecutor().run(request([snapshotStep]))
        #expect(looking.status == .refused && looking.steps[0].next == .blockedTarget)
        #expect(looking.steps[0].detail?.contains("You blocked \(FakeCuaWorld.bundleID) in Picky settings") == true)
        let opening = await h.makeExecutor().run(request([.init(op: .open, app: FakeCuaWorld.bundleID)]))
        #expect(opening.steps[0].next == .blockedTarget)
        // An entry also covers the identifiers under it, as the fixed list does: "test.app" blocks "test.app.fixture".
        h.userSettings = .init(blockedBundleIDs: ["test.app"])
        let underVendor = await h.makeExecutor().run(request([snapshotStep]))
        #expect(underVendor.status == .refused && underVendor.steps[0].next == .blockedTarget)
        #expect(h.world.calls.isEmpty && h.approver.requests.isEmpty)
    }

    @Test func aRefIntoAnAppTheUserBlockedAfterTheSnapshotIsRefusedBeforeAnyInput() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let snapshot = await executor.run(request([snapshotStep]))
        let line = try #require(snapshot.steps.first?.snapshot?.split(separator: "\n").first { $0.contains("button \"Increment\"") })
        let ref = String(line.split(separator: " ")[0])

        h.userSettings = .init(blockedBundleIDs: [FakeCuaWorld.bundleID])
        let result = await executor.run(request([.init(op: .click, target: .ref(ref))]))
        #expect(result.status == .stopped && result.steps[0].next == .blockedTarget)
        #expect(h.world.count("click") == 0 && h.approver.requests.isEmpty)
    }

    /// Picky re-reads the window after every input, so inputs that fill or move content ask the engine to answer as soon
    /// as they are delivered (design 8.7). Clicks and keys, which open popups the executor looks for once, keep the
    /// engine's wait for a new window; reads and menus have no such wait.
    @Test func contentInputsAskTheEngineNotToWaitForNewWindowsAndClicksAndKeysDo() async throws {
        let h = Harness()
        let textbox = PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .textbox, name: "Name"))
        let result = await h.makeExecutor().run(request([
            click,
            .init(op: .set, target: textbox, value: "Ada"),
            .init(op: .type, target: textbox, text: " L"),
            .init(op: .key, app: FakeCuaWorld.bundleID, combo: "tab"),
            .init(op: .key, app: FakeCuaWorld.bundleID, combo: "shift+tab"),
            .init(op: .scroll, app: FakeCuaWorld.bundleID, direction: .down),
            .init(op: .menu, app: FakeCuaWorld.bundleID, path: ["File", "Save"]),
        ]))
        #expect(result.status == .completed)
        let unwaited: Set<String> = ["set_value", "type_text", "scroll"]
        #expect(Set(h.world.calls.map(\.tool)).isSuperset(of: unwaited.union(["click", "press_key", "hotkey", "invoke_menu"])))
        for call in h.world.calls {
            #expect(call.args["post_action_wait"] == (unwaited.contains(call.tool) ? .string("none") : nil), "\(call.tool)")
        }
    }

    /// Design 8.10: Picky does not ask before it operates, whoever calls. Only a `confirm` step asks.
    @Test func everyKindOfInputRunsWithoutAskingForEveryKindOfCaller() async throws {
        let steps: [PickyDeviceControlStep] = [
            click,
            .init(op: .type, target: .selector(.init(app: FakeCuaWorld.bundleID, role: .textbox, name: "Name")), text: "Ada"),
            .init(op: .key, app: FakeCuaWorld.bundleID, combo: "cmd+s"),
            .init(op: .menu, app: FakeCuaWorld.bundleID, path: ["File", "Save"]),
        ]
        let callers: [(sessionId: String?, origin: PickyDeviceControlCaller.Origin?)] = [
            ("pickle-1", .desktop), ("picky", .desktop), ("picky", .remote), (nil, nil),
        ]
        for caller in callers {
            let h = Harness()
            let result = await h.makeExecutor().run(request(steps, sessionId: caller.sessionId, turn: 1, origin: caller.origin))
            #expect(result.status == .completed, "caller \(caller)")
            #expect(h.approver.requests.isEmpty, "caller \(caller)")
            #expect(h.world.count("click") == 1)
        }
    }

    @Test func aConfirmStepOfAPhoneRunIsAskedAsRemoteAndADesktopOneIsNot() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        _ = await executor.run(request([.init(op: .confirm, label: "Go")], sessionId: "picky", turn: 8, origin: .remote))
        #expect(h.approver.requests.last?.kind == .confirm(label: "Go") && h.approver.requests.last?.isRemote == true)
        _ = await executor.run(request([.init(op: .confirm, label: "Go")], sessionId: "pickle-1", turn: 1, origin: .desktop))
        #expect(h.approver.requests.count == 2 && h.approver.requests.last?.isRemote == false)
    }

    @Test func addressBarKeysAreRefusedUpFront() async throws {
        let h = Harness()
        let key = await h.makeExecutor().run(request([.init(op: .key, app: FakeCuaWorld.bundleID, combo: "cmd+l")]))
        #expect(key.status == .refused && key.steps[0].next == .blockedTarget)
        #expect(h.world.calls.isEmpty)
    }

    @Test func withoutAccessibilityOrTheEngineEveryRequestIsRefusedWithTheMatchingNext() async throws {
        var h = Harness()
        h.trusted = false
        let permission = await h.makeExecutor().run(request([snapshotStep]))
        #expect(permission.status == .refused && permission.steps[0].next == .needsPermission)
        h.trusted = true
        h.engineAvailable = false
        let engine = await h.makeExecutor().run(request([snapshotStep]))
        #expect(engine.status == .refused && engine.steps[0].next == .engineUnavailable)
        #expect(h.world.calls.isEmpty)
    }

    @Test func aSecondRequestWhileOneRunsIsRefusedAsWindowBusy() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        var release: CheckedContinuation<Void, Never>?
        var reachedGate: CheckedContinuation<Void, Never>?
        h.world.gate = {
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                release = continuation
                reachedGate?.resume()
                reachedGate = nil
            }
        }
        let first = Task { await executor.run(request([snapshotStep])) }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            if release != nil { continuation.resume() } else { reachedGate = continuation }
        }
        #expect(executor.isBusy)
        let second = await executor.run(request([snapshotStep]))
        #expect(second.status == .refused && second.steps[0].next == .windowBusy)
        release?.resume()
        let firstResult = await first.value
        #expect(firstResult.status == .completed)
        #expect(!executor.isBusy)
    }

    // MARK: User intervention and limits

    @Test func aUserActionDuringAStepStopsBeforeTheNextOne() async throws {
        let h = Harness()
        let intervention = h.intervention
        // The user clicks in the target window while the first click is being delivered.
        h.world.afterCall = { tool in if tool == "click" { intervention.interruption = .userInteractedWithTarget } }
        let result = await h.makeExecutor().run(request([
            .init(op: .click, target: button()), .init(op: .click, target: button()), snapshotStep,
        ]))
        #expect(result.status == .stopped)
        #expect(h.world.count("click") == 1)
        #expect(result.steps.count == 2)
        #expect(result.steps[0].dispatched)
        #expect(result.steps[1].effect == .partial && result.steps[1].next == .userTookOver && result.steps[1].dispatched == false)
    }

    @Test func aUserActionWhileThePopupsAreReadRightBeforeAnInputStopsItUnsent() async throws {
        let h = Harness()
        let intervention = h.intervention
        var approached = false
        h.presenter.onApproach = { _ in approached = true }
        // The last look at the app's popups, after the mascot set off, is when the user clicks.
        h.world.afterCall = { tool in if tool == "list_windows", approached { intervention.interruption = .userInteractedWithTarget } }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button())]))
        #expect(h.world.count("click") == 0)
        #expect(result.status == .stopped)
        #expect(result.steps[0].next == .userTookOver && result.steps[0].dispatched == false)
    }

    // MARK: Front app restore

    private let userApp = PickyDeviceControlFrontRestorePolicy.App(pid: 9001, bundleID: "com.example.editor")
    private func targetApp(_ h: Harness) -> PickyDeviceControlFrontRestorePolicy.App {
        .init(pid: h.world.pid, bundleID: FakeCuaWorld.bundleID)
    }

    /// The user's editor is in front; the engine's `bring_to_front` brings forward whatever pid it names.
    private func restoreHarness() -> Harness {
        let h = Harness()
        let (front, userApp, target) = (h.front, userApp, targetApp(h))
        front.app = userApp
        h.world.onBringToFront = { pid in front.app = pid == userApp.pid ? userApp : target }
        return h
    }

    /// The apps Picky put back through the engine.
    private func putBack(_ h: Harness) -> [Int] {
        h.world.calls.filter { $0.tool == "bring_to_front" }.compactMap { $0.args["pid"]?.intValue }
    }

    @Test func aTargetPulledForwardByAStepGivesTheFrontBackToTheUsersApp() async throws {
        let h = restoreHarness()
        let (world, front, target) = (h.world, h.front, targetApp(h))
        world.afterCall = { tool in if tool == "click" { front.app = target } }
        h.running.frontWindows[userApp.pid] = 4242
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        // The restore is not a takeover: the run ran to its end.
        #expect(result.status == .completed && result.steps.count == 2)
        // Through the engine: macOS may ignore Picky asking from behind.
        #expect(putBack(h) == [userApp.pid] && front.activations.isEmpty)
        // With the user's topmost window: the engine refuses a pid alone when the app has several.
        #expect(h.world.calls.last { $0.tool == "bring_to_front" }?.args["window_id"]?.intValue == 4242)
        #expect(front.app == userApp)
    }

    @Test func aTargetTheUserAlreadyHadInFrontIsNeverRestored() async throws {
        let h = restoreHarness()
        h.front.app = targetApp(h)
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), .init(op: .click, target: button())]))
        #expect(result.status == .completed)
        #expect(putBack(h).isEmpty && h.front.activations.isEmpty)
    }

    @Test func hardwareInputBetweenTheDispatchAndTheCheckKeepsTheFrontAsItIs() async throws {
        let h = restoreHarness()
        let (world, front, target, intervention) = (h.world, h.front, targetApp(h), h.intervention)
        world.afterCall = { tool in
            if tool == "click" { front.app = target; intervention.hardwareInputCount += 1 }
        }
        _ = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(putBack(h).isEmpty && front.activations.isEmpty)
        #expect(front.app == target)
    }

    @Test func aLateActivationIsCaughtBeforeTheNextStepStarts() async throws {
        let h = restoreHarness()
        let (front, target, presenter) = (h.front, targetApp(h), h.presenter)
        // The target comes forward after the click was graded; the next step has not started yet.
        presenter.onStepEnded = { if presenter.stepResults.count == 1 { front.app = target } }
        var restoredWhenStepTwoStarted: [Int] = []
        presenter.onStepStarted = { restoredWhenStepTwoStarted.append(self.putBack(h).count) }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(result.status == .completed)
        #expect(restoredWhenStepTwoStarted == [0, 1])
        #expect(putBack(h) == [userApp.pid])
    }

    @Test func aLateActivationAfterTheLastStepIsCaughtAtRunEnd() async throws {
        let h = restoreHarness()
        let (front, target, presenter) = (h.front, targetApp(h), h.presenter)
        presenter.onStepEnded = { front.app = target }
        _ = await h.makeExecutor().run(request([.init(op: .click, target: button())]))
        #expect(putBack(h) == [userApp.pid])
        #expect(front.app == userApp)
    }

    @Test func aKeyStepThatPullsTheTargetForwardIsRestoredToo() async throws {
        let h = restoreHarness()
        let (world, front, target) = (h.world, h.front, targetApp(h))
        world.afterCall = { tool in if tool == "press_key" { front.app = target } }
        _ = await h.makeExecutor().run(request([.init(op: .key, app: FakeCuaWorld.bundleID, combo: "enter")]))
        #expect(putBack(h) == [userApp.pid])
    }

    @Test func whenTheEngineCannotPutTheUsersAppBackMacOSIsAskedOnce() async throws {
        let h = restoreHarness()
        let (world, front, target) = (h.world, h.front, targetApp(h))
        world.afterCall = { tool in if tool == "click" { front.app = target } }
        world.transportFailureOnTool = "bring_to_front"
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(result.status == .completed)
        #expect(putBack(h) == [userApp.pid])
        #expect(front.activations == [userApp])
    }

    @Test func aClickWhileTheEngineFailsToPutTheAppBackKeepsTheAppTheUserPicked() async throws {
        let h = restoreHarness()
        let (world, front, target, intervention) = (h.world, h.front, targetApp(h), h.intervention)
        // The user switches apps while the engine is asked, and the engine then fails.
        world.afterCall = { tool in
            if tool == "click" { front.app = target }
            if tool == "bring_to_front" { intervention.hardwareInputCount += 1 }
        }
        world.transportFailureOnTool = "bring_to_front"
        _ = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(putBack(h) == [userApp.pid])
        #expect(front.activations.isEmpty)
    }

    @Test func aStepCancelledAfterItPulledTheTargetForwardStillGivesTheFrontBack() async throws {
        let h = restoreHarness()
        let executor = h.makeExecutor()
        let (world, front, target) = (h.world, h.front, targetApp(h))
        world.afterCall = { [weak executor] tool in if tool == "click" { front.app = target; executor?.cancel() } }
        let result = await executor.run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(result.steps.last?.next == .cancelled)
        #expect(putBack(h) == [userApp.pid] && front.activations.isEmpty)
        #expect(front.app == userApp)
    }

    @Test func theRunStopsWhenItsTimeBudgetIsSpent() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let never = PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .button, name: "Nope"))
        let result = await executor.run(request([
            .init(op: .waitFor, target: never, timeoutMs: 100_000), snapshotStep,
        ], maxDurationMs: 2000))
        #expect(result.status == .stopped)
        #expect(result.steps.count == 1)
        #expect(result.steps[0].effect == .refused && result.steps[0].next == .observeBeforeRetry)
        #expect(h.clock.seconds - 1000 < 5)
    }

    @Test func waitingForAConfirmAnswerDoesNotSpendTheTimeBudget() async throws {
        let h = Harness()
        h.approver.onAsk = { [clock = h.clock] in clock.seconds += 100 }
        let result = await h.makeExecutor().run(request([.init(op: .confirm, label: "Go"), .init(op: .click, target: button())], maxDurationMs: 5000))
        #expect(result.status == .completed)
        #expect(h.world.count("click") == 1)
    }

    @Test func anEngineThatDiesDuringAnInputLeavesAPartialNotSafeToRetry() async throws {
        let h = Harness()
        h.world.transportFailureOnTool = "click"
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button())]))
        #expect(result.status == .stopped)
        #expect(result.steps[0].effect == .partial && result.steps[0].retrySafe == false && result.steps[0].next == .observeBeforeRetry)
    }

    @Test func aConfirmStepAsksAndOnlyContinuesOnAYes() async throws {
        let h = Harness()
        let denied = Harness()
        denied.approver.allow = false
        let step = PickyDeviceControlStep(op: .confirm, label: "Press Sign up")
        let yes = await h.makeExecutor().run(request([step, snapshotStep]))
        #expect(yes.status == .completed)
        #expect(h.approver.requests.first?.kind == .confirm(label: "Press Sign up"))
        let no = await denied.makeExecutor().run(request([step, snapshotStep]))
        #expect(no.status == .stopped && no.steps.count == 1 && no.steps[0].next == .needsApproval)
    }

    // MARK: Menu window, receipts, approval budget, caller

    private func menuStep() -> PickyDeviceControlStep { .init(op: .menu, app: FakeCuaWorld.bundleID, path: ["File", "Save"]) }

    @Test func aMenuAskedOfTheWrongWindowRetriesOnceWithTheKeyWindowTheEngineNames() async throws {
        let h = Harness()
        h.world.hasSecondWindow = true
        // The front window (77) is not the app's key window; the second one (78) is.
        h.world.menuKeyWindowReport = (focused: 78, main: 78)
        let result = await h.makeExecutor().run(request([menuStep()]))
        #expect(result.status == .completed)
        let menuCalls = h.world.calls.filter { $0.tool == "invoke_menu" }
        #expect(menuCalls.map { $0.args["window_id"] } == [.number(77), .number(78)])
        // The mark moves to the key window the menu now goes to.
        #expect(h.presenter.operated.map(\.windowID) == [77, 78])
        #expect(result.steps[0].dispatched && result.steps[0].effect != .refused)
        #expect(h.approver.requests.isEmpty)
    }

    /// trycua/cua#9300: the engine launches apps from a copy of its own executable. When that copy cannot run, nothing
    /// was launched and asking again meets the same engine.
    @Test func aLaunchWhoseEngineLauncherFailsAsksTheUserToOpenTheApp() async throws {
        let h = Harness()
        h.world.launchHelperFails = true
        let result = await h.makeExecutor().run(request([.init(op: .open, app: FakeCuaWorld.bundleID), snapshotStep]))
        #expect(result.status == .stopped && result.steps.count == 1)
        #expect(result.steps[0].effect == .refused && result.steps[0].dispatched == false && result.steps[0].next == .needsTakeover)
        #expect(result.steps[0].detail?.hasPrefix("Nothing was launched: Picky's device control engine could not start its launcher. Ask the user to open ") == true)
    }

    /// trycua/cua#8666: a background Save the app did not confirm may have saved. It is not a refusal to hand over or
    /// retry, and the agent is told to look at the document first.
    @Test func anUnconfirmedBackgroundSaveIsDeliveredAndNotSafeToRepeatBeforeLooking() async throws {
        let h = Harness()
        h.world.saveIndeterminate = true
        let result = await h.makeExecutor().run(request([menuStep()]))
        #expect(result.status == .completed && result.steps.count == 1)
        let step = result.steps[0]
        #expect(step.dispatched && step.effect == .unverifiable && step.evidence == .deliveryAccepted)
        #expect(step.retrySafe == false && step.next == .observeBeforeRetry)
        #expect(step.detail == "The save was sent but the app did not confirm it, so the document may already be saved. Check the window's edited mark or the file before saving again.")
        #expect(h.world.count("invoke_menu") == 1)
    }

    @Test func aMenuWhoseAppHasNoAgreedKeyWindowIsNotRetriedAndAsksForTakeover() async throws {
        let h = Harness()
        h.world.hasSecondWindow = true
        h.world.menuKeyWindowReport = (focused: 78, main: nil)
        let result = await h.makeExecutor().run(request([menuStep()]))
        #expect(result.status == .stopped)
        #expect(h.world.count("invoke_menu") == 1)
        #expect(result.steps[0].effect == .refused && result.steps[0].dispatched == false && result.steps[0].next == .needsTakeover)
    }

    @Test func aTransportFailureDuringAnInputEndsTheWindowsRefs() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let first = await executor.run(request([snapshotStep]))
        let line = try #require(first.steps.first?.snapshot?.split(separator: "\n").first { $0.contains("button \"Increment\"") })
        let ref = String(line.split(separator: " ")[0])

        h.world.transportFailureOnTool = "click"
        let failed = await executor.run(request([.init(op: .click, target: .ref(ref))]))
        #expect(failed.steps[0].effect == .partial && failed.steps[0].retrySafe == false)

        // The click may have landed, so the ref no longer names what the user saw.
        h.world.transportFailureOnTool = nil
        let reuse = await executor.run(request([.init(op: .read, target: .ref(ref))]))
        #expect(reuse.status == .stopped)
        #expect(reuse.steps[0].effect == .refused && reuse.steps[0].next == .observeBeforeRetry)
    }

    @Test func allAsksOfOneRunShareTheApprovalWaitAllowance() async throws {
        let h = Harness()
        h.approver.onAsk = { [clock = h.clock] in clock.seconds += 100 }
        let confirm = PickyDeviceControlStep(op: .confirm, label: "Go")
        let result = await h.makeExecutor().run(request([confirm, confirm, confirm]))
        // 100 s of the 110 s allowance went on the first ask; the second may wait only the remaining 10 s,
        // which it spends too; the third gets no ask at all.
        #expect(h.approver.requests.count == 2)
        #expect(h.approver.requests[0].timeout == 110)
        #expect(abs(h.approver.requests[1].timeout - 10) < 0.001)
        #expect(result.status == .stopped)
        #expect(result.steps.count == 3)
        #expect(result.steps[2].effect == .refused && result.steps[2].next == .needsApproval)
        // The user said yes twice; the third question never came, and the run says time ran out rather than "declined".
        #expect(result.steps[2].detail == "This run ran out of time to ask you.")
    }

    @Test func theApprovalAllowanceStartsFreshForEveryRun() async throws {
        let h = Harness()
        h.approver.onAsk = { [clock = h.clock] in clock.seconds += 100 }
        let executor = h.makeExecutor()
        let confirm = PickyDeviceControlStep(op: .confirm, label: "Go")
        _ = await executor.run(request([confirm]))
        let again = await executor.run(request([confirm]))
        #expect(again.status == .completed)
        #expect(h.approver.requests.last?.timeout == 110)
    }

    // MARK: Cancellation, deadline, frontmost, restart, guide

    @Test func cancellingStopsWaitingForTheEngineCallInFlightAndTheInputReportsPartial() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        h.world.holdTool = "click"
        let world = h.world
        h.world.afterCall = { tool in if tool == "click" { executor.cancel() } }

        let result = await executor.run(request([.init(op: .click, target: button()), snapshotStep]))

        // The click is still unanswered inside the engine; the run did not wait for it.
        #expect(world.holdIsActive)
        #expect(result.status == .stopped && result.steps.count == 1)
        #expect(result.steps[0].effect == .partial && result.steps[0].next == .cancelled)
        #expect(result.steps[0].dispatched && result.steps[0].retrySafe == false)
        #expect(world.count("end_session") == 0 && !executor.isBusy)
        world.releaseHeld()
    }

    @Test func cancellingWhileAConfirmQuestionIsOpenWithdrawsItAndSendsNothing() async throws {
        let h = Harness()
        h.approver.holdsUntilCancelled = true
        let executor = h.makeExecutor()
        let run = Task { await executor.run(request([.init(op: .confirm, label: "Go"), .init(op: .click, target: button())])) }
        while !h.approver.isAsking { await Task.yield() }

        executor.cancel()
        let result = await run.value

        #expect(h.approver.cancelCount == 1)
        #expect(result.status == .stopped)
        #expect(result.steps[0].next == .cancelled && result.steps[0].dispatched == false)
        #expect(h.world.count("click") == 0)
    }

    @Test func aCancelWithNoActiveRunDoesNotStopTheNextOne() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        executor.cancel()
        let result = await executor.run(request([snapshotStep]))
        #expect(result.status == .completed)
    }

    @Test func everyEngineCallIsBoundedByWhatIsLeftOfTheRunsBudget() async throws {
        let h = Harness()
        let clock = h.clock
        // The click lands late: 2.5 s of the 3 s budget go while it is in flight.
        h.world.afterCall = { tool in if tool == "click" { clock.seconds += 2.5 } }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button())], maxDurationMs: 3000))
        #expect(result.status == .completed)
        let timeouts = h.world.timeouts
        #expect(timeouts.allSatisfy { $0.seconds <= 3 })
        // The re-read after the click had half a second left and is given the one-second floor, not the default 30.
        let reread = try #require(timeouts.last { $0.tool == "get_window_state" })
        #expect(reread.seconds == 1)
    }

    /// Since Cua 0.73.0 the engine types a text field's value one confirmed character at a time: 1,000 characters
    /// took 21 s on 2026-12-04 (design 8.7). A long value must not be cut off at the default 30 s while the engine is
    /// still typing it, and the run's budget must still bound it.
    @Test func aLongValueIsGivenTheTimeTheEngineNeedsToTypeItWithinTheRunsBudget() async throws {
        let nameBox = PickyDeviceControlTarget.selector(.init(app: FakeCuaWorld.bundleID, role: .textbox, name: "Name"))
        let twoThousandCharacters = String(repeating: "a", count: 2000)
        let secondsTheEngineNeeds = 42.0

        let roomy = Harness()
        let written = await roomy.makeExecutor().run(request([.init(op: .set, target: nameBox, value: twoThousandCharacters)], maxDurationMs: 300_000))
        #expect(written.status == .completed)
        let write = try #require(roomy.world.timeouts.last { $0.tool == "set_value" })
        #expect(write.seconds >= secondsTheEngineNeeds)

        let replacing = Harness()
        _ = await replacing.makeExecutor().run(request([.init(op: .type, target: nameBox, text: twoThousandCharacters, replace: true)], maxDurationMs: 300_000))
        let replace = try #require(replacing.world.timeouts.last { $0.tool == "set_value" })
        #expect(replace.seconds >= secondsTheEngineNeeds)

        let tight = Harness()
        _ = await tight.makeExecutor().run(request([.init(op: .set, target: nameBox, value: twoThousandCharacters)], maxDurationMs: 20_000))
        let bounded = try #require(tight.world.timeouts.last { $0.tool == "set_value" })
        #expect(bounded.seconds <= 20)
    }



    // MARK: Chrome, authorize, processes

    /// Design 8.10: Chrome pages are picky chrome's. picky device refuses them up front, without touching the engine.
    @Test func aChromiumTargetIsRefusedWithWhereToGoInstead() async throws {
        let h = Harness()
        for app in ["com.google.Chrome", "com.microsoft.edgemac"] {
            let result = await h.makeExecutor().run(request([.init(op: .snapshot, app: app)]))
            #expect(result.steps[0].next == .correctRequest)
            #expect(result.steps[0].detail?.contains("picky chrome") == true)
        }
        let selector = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", role: .button, name: "Go"))
        let click = await h.makeExecutor().run(request([.init(op: .click, target: selector)]))
        #expect(click.steps[0].next == .correctRequest)
        #expect(h.world.calls.isEmpty)
    }

    /// The window an input goes to carries the operated-window mark naming the caller (design 8.11); looking leaves none.
    @Test func everyInputMarksTheWindowItGoesToWithTheCallerAndALookMarksNothing() async throws {
        let h = Harness()
        let looked = await h.makeExecutor().run(request([snapshotStep]))
        #expect(looked.status == .completed)
        #expect(h.presenter.operated.isEmpty)
        let result = await h.makeExecutor().run(request([
            snapshotStep, .init(op: .click, target: button()),
            .init(op: .key, app: FakeCuaWorld.bundleID, combo: "cmd+s"),
        ], sessionId: "pickle-1"))
        #expect(result.status == .completed)
        #expect(h.presenter.operated.map(\.windowID) == [h.world.windowID, h.world.windowID])
        #expect(h.presenter.operated.allSatisfy { $0.caller.sessionId == "pickle-1" && $0.caller.label == "Release notes" })
        #expect(h.presenter.endCount == 2)
        // A completed run leaves its marks waiting for the caller's next run.
        #expect(h.presenter.awaitedNextRun == [true, true])
        #expect(h.presenter.started.last?.sessionId == "pickle-1")
    }

    /// picky chrome sends indicate after a command acted on a tab: it is answered at once, like authorize, and hands the
    /// tab's title and the caller to the presenter, which marks the window showing it.
    @Test func indicateAnswersAtOnceAndHandsTheTabTitleToThePresenter() async throws {
        var h = Harness()
        h.trusted = false
        h.engineAvailable = false
        let result = await h.makeExecutor().run(request([.init(op: .indicate, app: "com.google.Chrome", title: "Roadmap")], sessionId: "picky"))
        #expect(result.status == .completed && result.steps[0].effect == .confirmed)
        #expect(h.presenter.tabs.map(\.pageTitle) == ["Roadmap"])
        #expect(h.presenter.tabs.first?.bundleID == "com.google.Chrome" && h.presenter.tabs.first?.caller.sessionId == "picky")
        #expect(h.world.calls.isEmpty && h.intervention.begins == 0 && h.presenter.started.isEmpty)
        // A title that came cut is handed on as only a beginning.
        _ = await h.makeExecutor().run(request([.init(op: .indicate, app: "com.google.Chrome", title: "Request a Certificate of Employment · Haneul Sh", titleCut: true)], sessionId: "picky"))
        #expect(h.presenter.tabs.map(\.titleIsCut) == [false, true])

        h.userSettings = .init(isEnabled: false)
        let off = await h.makeExecutor().run(request([.init(op: .indicate, app: "com.google.Chrome", title: "Roadmap")]))
        #expect(off.status == .refused && off.steps[0].next == .turnedOff)
        h.userSettings = .init()
        let untitled = await h.makeExecutor().run(request([.init(op: .indicate, app: "com.google.Chrome", title: " ")]))
        #expect(untitled.status == .refused && untitled.steps[0].next == .correctRequest)
        #expect(h.presenter.tabs.count == 2)
    }

    /// picky chrome brackets each command with consent_watch so Chrome's allow dialog can be answered for the user.
    /// It is answered at once like authorize, and only reaches the watcher when device control may touch Chrome.
    @Test func consentWatchReachesTheWatcherOnlyWhenChromeMayBeOperated() async throws {
        var h = Harness()
        h.trusted = false
        h.engineAvailable = false
        let begin = await h.makeExecutor().run(request([.init(op: .consentWatch, app: "com.google.Chrome", active: true)], sessionId: "pickle-1"))
        let end = await h.makeExecutor().run(request([.init(op: .consentWatch, app: "com.google.Chrome", active: false)], sessionId: "pickle-1"))
        #expect(begin.status == .completed && end.status == .completed)
        #expect(h.consentWatcher.signals.map(\.active) == [true, false])
        #expect(h.consentWatcher.signals.allSatisfy { $0.sessionId == "pickle-1" })
        #expect(h.world.calls.isEmpty)

        let missing = await h.makeExecutor().run(request([.init(op: .consentWatch, app: "com.google.Chrome")]))
        #expect(missing.status == .refused && missing.steps[0].next == .correctRequest)
        h.userSettings = .init(isEnabled: false)
        let off = await h.makeExecutor().run(request([.init(op: .consentWatch, app: "com.google.Chrome", active: true)]))
        #expect(off.status == .refused && off.steps[0].next == .turnedOff)
        h.userSettings = .init(blockedBundleIDs: ["com.google.Chrome"])
        let blocked = await h.makeExecutor().run(request([.init(op: .consentWatch, app: "com.google.Chrome", active: true)]))
        #expect(blocked.status == .refused)
        #expect(h.consentWatcher.signals.count == 2)
    }

    /// No native run came before, so the engine's app list is empty: the chip names the app by what macOS shows for it.
    @Test func indicateNamesTheAppByItsRunningNameWhenNoNativeRunListedIt() async throws {
        let h = Harness()
        h.running.names["com.google.Chrome"] = "Google Chrome"
        let result = await h.makeExecutor().run(request([.init(op: .indicate, app: "com.google.Chrome", title: "Roadmap")], sessionId: "picky"))
        #expect(result.status == .completed)
        #expect(h.presenter.tabs.map(\.appName) == ["Google Chrome"])
    }

    /// picky chrome sends authorize before every command that touches Chrome. It is the settings and block-list
    /// check only: nothing is asked, the engine is never called, and Accessibility is not needed.
    @Test func authorizeAsksNothingAndWorksWithoutAccessibilityOrTheEngine() async throws {
        var h = Harness()
        h.trusted = false
        h.engineAvailable = false
        let result = await h.makeExecutor().run(request([.init(op: .authorize, app: "com.google.Chrome")], turn: 7))
        #expect(result.status == .completed && result.steps[0].effect == .confirmed)
        #expect(h.approver.requests.isEmpty)
        #expect(h.world.calls.isEmpty)
    }

    @Test func authorizeIsRefusedWhenDeviceControlIsOffOrChromeIsBlocked() async throws {
        let h = Harness()
        h.userSettings = .init(isEnabled: false)
        let off = await h.makeExecutor().run(request([.init(op: .authorize, app: "com.google.Chrome")]))
        #expect(off.status == .refused && off.steps[0].next == .turnedOff)
        h.userSettings = .init(blockedBundleIDs: ["com.google.Chrome"])
        let blocked = await h.makeExecutor().run(request([.init(op: .authorize, app: "com.google.Chrome")]))
        #expect(blocked.steps[0].next == .blockedTarget)
        #expect(h.approver.requests.isEmpty && h.world.calls.isEmpty)
    }

    @Test func authorizeWithAnUsableFileAsksNothingAndARefusedPathStopsTheRun() async throws {
        let h = Harness()
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("picky-upload-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("report.pdf").path
        try Data("pdf".utf8).write(to: URL(fileURLWithPath: file))
        let allowed = await h.makeExecutor().run(request([.init(op: .authorize, app: "com.google.Chrome", files: [file])]))
        #expect(allowed.status == .completed)
        let refused = await h.makeExecutor().run(request([.init(op: .authorize, app: "com.google.Chrome", files: [NSHomeDirectory() + "/.ssh/id_ed25519"])]))
        #expect(refused.steps[0].next == .blockedTarget)
        #expect(h.approver.requests.isEmpty)
    }

    /// A user takeover that ended a native run must not stop picky chrome: the check holds no run state of its own.
    @Test func authorizeIgnoresAnInterruptionLeftByAnEarlierRun() async throws {
        let h = Harness()
        h.intervention.interruption = .userInteractedWithTarget
        let result = await h.makeExecutor().run(request([.init(op: .authorize, app: "com.google.Chrome")]))
        #expect(result.status == .completed && result.steps[0].effect == .confirmed)
        #expect(h.intervention.begins == 0)
    }

    /// A native run in progress must not make picky chrome commands wait or fail as window_busy.
    @Test func authorizeIsNotRefusedAsBusyWhileANativeRunIsActive() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        var release: CheckedContinuation<Void, Never>?
        var reachedGate: CheckedContinuation<Void, Never>?
        h.world.gate = {
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                release = continuation
                reachedGate?.resume()
                reachedGate = nil
            }
        }
        let native = Task { await executor.run(request([snapshotStep])) }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            if release != nil { continuation.resume() } else { reachedGate = continuation }
        }
        #expect(executor.isBusy)
        let check = await executor.run(request([.init(op: .authorize, app: "com.google.Chrome")]))
        #expect(check.status == .completed)
        #expect(executor.isBusy)
        release?.resume()
        #expect(await native.value.status == .completed)
    }

    /// An upload path the policy refuses is a refused run, like the block lists, so picky chrome exits 2.
    @Test func anUploadPathTheLocationPolicyRefusesIsARefusedRun() async throws {
        let h = Harness()
        let refused = await h.makeExecutor().run(request([.init(op: .authorize, app: "com.google.Chrome", files: [NSHomeDirectory() + "/.ssh/id_ed25519"])]))
        #expect(refused.status == .refused && refused.steps[0].next == .blockedTarget)
    }

    /// picky chrome needs Chrome running; opening it is the one picky device step a Chromium app may have.
    @Test func openingChromeIsAllowedButOperatingItStaysRefused() async throws {
        let h = Harness()
        let opened = await h.makeExecutor().run(request([.init(op: .open, app: "com.google.Chrome")]))
        #expect(opened.steps[0].next != .correctRequest, "\(opened.steps)")
        #expect(h.world.count("launch_app") == 1)
        let snapshot = await h.makeExecutor().run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(snapshot.steps[0].next == .correctRequest)
        #expect(h.world.count("launch_app") == 1)
    }

    /// 2026-10-31: the engine's app list named one process of a bundle only, a second one with no window, and the
    /// window the user worked in was "not open". macOS lists every process, so its list is read too.
    @Test func aWindowIsFoundWhenTheEngineListsOnlyAnotherProcessOfTheApp() async throws {
        let h = Harness()
        h.world.engineListsOnlyOtherProcess = true
        h.running.pids[FakeCuaWorld.bundleID] = [h.world.otherPID, h.world.pid]
        let result = await h.makeExecutor().run(request([snapshotStep]))
        #expect(result.status == .completed, "\(result.steps)")
        #expect(result.steps[0].snapshot?.split(separator: "\n").first?.hasPrefix("window \(h.world.windowID)") == true)
    }

    /// Cua 0.39 numbers each `list_windows` answer from 0, so the app's other process reported its front window
    /// with a lower `z_index` than a window behind it. macOS's own stacking decides between processes.
    @Test func theFrontWindowAcrossTwoProcessesOfTheAppFollowsMacOSStacking() async throws {
        let h = Harness()
        h.world.otherProcessWindowID = 79
        h.running.pids[FakeCuaWorld.bundleID] = [h.world.pid, h.world.otherPID]
        h.running.frontToBack = [5, 79, 12, h.world.windowID]
        let result = await h.makeExecutor().run(request([snapshotStep]))
        #expect(result.status == .completed, "\(result.steps)")
        #expect(result.steps[0].snapshot?.split(separator: "\n").first?.hasPrefix("window 79") == true)
    }

    @Test func scrollingAnAppWindowWithoutATargetScrollsByPages() async throws {
        let h = Harness()
        _ = await h.makeExecutor().run(request([.init(op: .scroll, app: FakeCuaWorld.bundleID, direction: .up, amount: 2)]))
        let scroll = try #require(h.world.calls.first { $0.tool == "scroll" })
        #expect(scroll.args["direction"] == .string("up") && scroll.args["by"] == .string("page") && scroll.args["amount"] == .number(2))
        #expect(h.approver.requests.isEmpty)
    }

    @Test func inputIsSentWhateverAppIsInFrontAndAnAppComingForwardDoesNotStopTheRun() async throws {
        // Picky no longer asks where the user is looking: a click, a key, and a menu all go to the target,
        // and nothing but the user's own clicks and keys (the intervention) can stop the run.
        let h = Harness()
        let result = await h.makeExecutor().run(request([
            snapshotStep, .init(op: .click, target: button()),
            .init(op: .key, app: FakeCuaWorld.bundleID, combo: "cmd+s"), menuStep(),
        ]))
        #expect(result.status == .completed)
        #expect(result.steps.allSatisfy { $0.next != .needsTakeover && $0.next != .userTookOver })
        #expect(h.world.count("click") == 1 && h.world.count("hotkey") == 1 && h.world.count("invoke_menu") == 1)
    }

    @Test func anElementWithoutTheOpenActionIsRefusedAsACorrectableRequestThatNamesTheKeyInstead() async throws {
        let h = Harness()
        h.world.chatRows = [["Chat room", "3"]]
        h.world.openActionUnsupported = true
        let result = await h.makeExecutor().run(request([snapshotStep, .init(op: .click, target: .selector(.init(app: FakeCuaWorld.bundleID, role: .cell, nameContains: "Chat room")), action: .open)]))
        let step = try #require(result.steps.last)
        #expect(step.effect == .refused && step.next == .correctRequest && step.dispatched == false)
        #expect(step.detail == "This element has no open action. Select it and press enter (key combo \"enter\") instead.")
    }

    @Test func anEngineThatRestartsMidRunEndsTheRunAtThatStepAndForgetsEveryRef() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let world = h.world
        let first = await executor.run(request([snapshotStep]))
        let line = try #require(first.steps.first?.snapshot?.split(separator: "\n").first { $0.contains("button \"Increment\"") })
        let ref = String(line.split(separator: " ")[0])

        // The engine process is replaced while the click is being delivered.
        world.afterCall = { tool in if tool == "click" { world.engineGeneration += 1 } }
        let result = await executor.run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(result.status == .stopped && result.steps.count == 1)
        #expect(result.steps[0].effect == .partial && result.steps[0].retrySafe == false && result.steps[0].next == .observeBeforeRetry)
        #expect(result.steps[0].detail?.contains("restarted") == true)

        // The new engine knows none of the old snapshots: the old ref is not accepted.
        world.afterCall = nil
        let reuse = await executor.run(request([.init(op: .read, target: .ref(ref))]))
        #expect(reuse.steps[0].effect == .refused && reuse.steps[0].next == .correctRequest)
    }

    @Test func anObservationThatMeetsARestartedEngineIsRefusedNotPartial() async throws {
        let h = Harness()
        let world = h.world
        world.afterCall = { tool in if tool == "list_windows" { world.engineGeneration += 1 } }
        let result = await h.makeExecutor().run(request([snapshotStep, snapshotStep]))
        #expect(result.status == .stopped && result.steps.count == 1)
        #expect(result.steps[0].effect == .refused && result.steps[0].dispatched == false && result.steps[0].next == .observeBeforeRetry)
    }

    @Test func refsFromBeforeAnEngineRestartBetweenRunsAreForgotten() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let first = await executor.run(request([snapshotStep]))
        let line = try #require(first.steps.first?.snapshot?.split(separator: "\n").first { $0.contains("button \"Increment\"") })
        let ref = String(line.split(separator: " ")[0])
        h.world.engineGeneration += 1

        let result = await executor.run(request([.init(op: .read, target: .ref(ref))]))

        #expect(result.steps[0].effect == .refused && result.steps[0].next == .correctRequest)
    }

    @Test func aRunWithInputIsRefusedWhileGuideModeIsUpButLookingIsNot() async throws {
        var h = Harness()
        h.guideActive = true
        let refused = await h.makeExecutor().run(request([snapshotStep, .init(op: .click, target: button())]))
        #expect(refused.status == .refused)
        #expect(refused.steps[0].next == .windowBusy && refused.steps[0].detail == "Picky is guiding you on screen right now.")
        #expect(h.world.calls.isEmpty)

        let looking = await h.makeExecutor().run(request([snapshotStep]))
        #expect(looking.status == .completed)
    }
}

/// The coordinator's own rules around the executor: which daemon request a cancel belongs to.
@MainActor
struct PickyDeviceControlCoordinatorTests {
    private func coordinator() -> PickyDeviceControlCoordinator {
        PickyDeviceControlCoordinator(
            activity: PickyMainAgentActivityStore(), questionPanel: { nil },
            process: PickyCuaDriverProcess(locate: { nil })
        )
    }

    private func event(_ id: String) -> PickyDeviceControlRequestedEvent {
        let json = """
        {"requestId":"\(id)","request":{"version":1,"caller":{"surface":"cli","origin":"external"},"steps":[{"op":"snapshot","app":"test.app.fixture"}],"limits":{"maxDurationMs":60000}}}
        """
        return try! JSONDecoder().decode(PickyDeviceControlRequestedEvent.self, from: Data(json.utf8))
    }

    /// Both daemon events can arrive in one main-actor turn, before the run's task has started.
    @Test func aCancelThatArrivesBeforeItsRunStartsEndsThatRunAsCancelledAndNoOther() async {
        let coordinator = coordinator()
        coordinator.cancel(requestID: "device-control-1")

        let cancelled = await coordinator.handle(event("device-control-1"))
        #expect(cancelled.status == .refused && cancelled.steps[0].next == .cancelled)

        // Only that request: the next one runs (here it ends at the missing engine, which is not a cancel).
        let other = await coordinator.handle(event("device-control-2"))
        #expect(other.steps[0].next != .cancelled)
    }
}
