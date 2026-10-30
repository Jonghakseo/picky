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
        /// The user's own Chrome, signed in, with one window. Not attached until a `browser_prepare` with a strategy.
        var hasUserChrome = false
        let userChromePID = 5151
        let userChromeWindowID = 91
        private(set) var userChromeAttached = false
        /// The engine lists only another Chrome process (one with its own profile and no window), not this one.
        var engineListsOnlyOtherChrome = false
        let otherChromePID = 6262
        /// How the engine answers the attachment to the user's Chrome.
        var userChromeAttachRefusal: String?
        /// Chrome asks "Allow remote debugging?" in a window of its own; the engine gives up before anyone answers.
        var userChromeAsksConsent = false
        /// The user answers after this many looks at Chrome's windows; nil never answers.
        var consentAnsweredAfterLooks: Int?
        let consentPromptWindowID = 92
        private(set) var consentPromptOpen = false
        private var looksWhilePromptOpen = 0
        private var consentGranted = false
        /// The user's Chrome tab in front; a click on a link with `target=_blank` puts a new one in front.
        private(set) var userChromeActiveTab = "tab-1"
        var clickOpensNewTab = false
        /// The engine keeps a tab target that is gone until the session is ended (measured 2026-10-30).
        var userChromeTargetStale = false
        /// A click on "Go" opens a JavaScript confirm: the engine answers refused (measured 2026-10-30), the dialog stays.
        var clickOpensDialog = false
        private(set) var openDialog: String?
        private(set) var dialogAnswers: [String] = []
        /// Page reads while a dialog is open: a real one waits a minute, so the executor must never send one.
        private(set) var readsDuringDialog = 0
        /// The page also has a file input, a button that opens a file picker, and a scrollable list.
        var pageHasFileInputAndList = false
        /// The address the page shows; a navigation goes there, or to `navigationLandsAt` (a sign-in redirect).
        private(set) var pageURL = "https://example.com/"
        var navigationLandsAt: String?

        func count(_ tool: String) -> Int { calls.filter { $0.tool == tool }.count }

        func call(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult {
            calls.append((tool, arguments))
            timeouts.append((tool, timeout))
            afterCall?(tool)
            if tool == holdTool { await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in held = continuation } }
            if tool == "start_session", let gate { await gate() }
            if transportFailureOnTool == tool { throw PickyCuaDriverError.connectionFailed("gone") }
            switch tool {
            case "end_session":
                if arguments["session"]?.stringValue?.hasSuffix("-chrome") == true { userChromeTargetStale = false }
                return ok([:])
            case "start_session":
                return ok([:])
            case "list_apps":
                var apps: [JSONValue] = [.object([
                    "bundle_id": .string(Self.bundleID), "name": .string("Fixture"), "pid": .number(Double(pid)), "running": .bool(true),
                ])]
                if hasUserChrome {
                    apps.append(.object([
                        "bundle_id": .string("com.google.Chrome"), "name": .string("Google Chrome"),
                        "pid": .number(Double(engineListsOnlyOtherChrome ? otherChromePID : userChromePID)), "running": .bool(true),
                    ]))
                }
                return ok(["apps": .array(apps)])
            case "list_windows" where arguments["pid"]?.intValue == otherChromePID:
                return ok(["windows": .array([])])
            case "list_windows" where arguments["pid"]?.intValue == userChromePID:
                if consentPromptOpen {
                    looksWhilePromptOpen += 1
                    if let after = consentAnsweredAfterLooks, looksWhilePromptOpen > after {
                        consentPromptOpen = false
                        consentGranted = true
                    }
                }
                var listed: [JSONValue] = [.object([
                    "window_id": .number(Double(userChromeWindowID)), "pid": .number(Double(userChromePID)), "title": .string("Bug reports | Notion"),
                    "is_on_screen": .bool(true), "layer": .number(0), "z_index": .number(1),
                ])]
                if consentPromptOpen {
                    listed.append(.object([
                        "window_id": .number(Double(consentPromptWindowID)), "pid": .number(Double(userChromePID)), "title": .string("Allow remote debugging?"),
                        "is_on_screen": .bool(true), "layer": .number(0), "z_index": .number(0),
                    ]))
                }
                return ok(["windows": .array(listed)])
            case "list_windows":
                // Cua's z_index grows toward the front: the second window is below the first.
                var listed: [JSONValue] = [windowRecord(windowID, title: "Fixture window", zIndex: 2)]
                if hasSecondWindow { listed.append(windowRecord(secondWindowID, title: "Second window", zIndex: 1)) }
                return ok(["windows": .array(listed)])
            case "get_window_state":
                snapshotCounter += 1
                return ok([
                    "snapshot_id": .string(snapshotID), "window_title": .string("Fixture window"), "truncated": .bool(false),
                    "elements": .array(elements), "tree_markdown": .string(treeMarkdown),
                ])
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
                counter += 1
                return ok(["effect": .string("unverifiable")])
            case "launch_app":
                return ok(["pid": .number(Double(pid))])
            case "browser_prepare" where arguments["strategy"] != nil:
                if let code = userChromeAttachRefusal { return refusal(code) }
                if userChromeAsksConsent, !consentGranted {
                    consentPromptOpen = true
                    return refusal("browser_wrong_target_refused")
                }
                userChromeAttached = true
                return ok(["action": .string("attached_existing_profile"), "prepared_pid": .number(Double(userChromePID))])
            case "browser_prepare":
                return ok(["prepared_pid": .number(Double(pid))])
            case "get_browser_state" where arguments["pid"]?.intValue == userChromePID && !userChromeAttached:
                return refusal("browser_consent_required")
            case "get_browser_state" where arguments["pid"]?.intValue == userChromePID:
                return ok([
                    "target_id": .string("target-u"),
                    "tabs": .array([.object(["tab_id": .string(userChromeActiveTab), "active": .bool(true)])]),
                ])
            case "get_browser_state" where userChromeTargetStale && arguments["target_id"] == .string("target-u"):
                return refusal("cannot attach to tab target: No target with given id found")
            case "get_browser_state" where arguments["tab_id"] == .string("tab-2"):
                return ok([
                    "snapshot": .object(["id": .string("p7"), "complete": .bool(true)]),
                    "page": .object(["title": .string("Second page"), "url": .string("https://example.com/second")]),
                    "refs": .array([.object(["ref": .string("p7:1"), "role": .string("heading"), "name": .string("Second page")])]),
                ])
            case "get_browser_state" where arguments["tab_id"] != nil && openDialog != nil:
                readsDuringDialog += 1
                return refusal("page_unresponsive")
            case "get_browser_state":
                var refs: [JSONValue] = [.object(["ref": .string("p1:1"), "role": .string("button"), "name": .string("Go"), "actions": .array([.string("click"), .string("pointer")])])]
                if pageHasFileInputAndList {
                    refs.append(.object(["ref": .string("p1:2"), "role": .string("button"), "name": .string("Choose file"), "actions": .array([.string("click"), .string("upload"), .string("pointer")])]))
                    refs.append(.object(["ref": .string("p1:3"), "role": .string("button"), "name": .string("Attach"), "actions": .array([.string("click"), .string("pointer")])]))
                    refs.append(.object(["ref": .string("p1:4"), "role": .string("generic"), "name": .string("Messages"), "actions": .array([.string("scroll")])]))
                }
                return ok([
                    "target_id": .string("target-1"),
                    "tabs": .array([.object(["tab_id": .string("tab-1"), "active": .bool(true)])]),
                    "snapshot": .object(["id": .string("p1"), "complete": .bool(true)]),
                    "page": .object(["title": .string("Page"), "url": .string(pageURL)]),
                    "refs": .array(refs),
                ])
            case "browser_dialog" where arguments["action"] == .string("inspect"):
                guard let openDialog else { return ok(["present": .bool(false)]) }
                return ok(["present": .bool(true), "dialog_id": .string(openDialog), "kind": .string("confirm")])
            case "browser_dialog":
                guard let openDialog, arguments["dialog_id"] == .string(openDialog) else { return refusal("browser_action_unavailable") }
                dialogAnswers.append(arguments["action"]?.stringValue ?? "")
                self.openDialog = nil
                return ok(["status": .string("ok")])
            case "browser_click" where clickOpensDialog && arguments["ref"] == .string("p1:1"):
                openDialog = "dialog-1"
                return refusal("browser_input_trust_unavailable")
            case "browser_set_input_files", "browser_pointer":
                return ok(["effect": .string("unverifiable")])
            case "scroll":
                return ok(["effect": .string("unverifiable")])
            case "browser_click" where clickOpensNewTab && arguments["tab_id"] == .string("tab-1"):
                userChromeActiveTab = "tab-2"
                return ok(["effect": .string("unverifiable")])
            case "browser_navigate":
                pageURL = navigationLandsAt ?? arguments["url"]?.stringValue ?? pageURL
                return ok(["effect": .string("unverifiable")])
            case "browser_click":
                return ok(["effect": .string("unverifiable")])
            case "press_key", "hotkey":
                counter += 1
                return ok(["effect": .string("unverifiable")])
            default:
                return refusal("unknown_tool")
            }
        }

        private func windowRecord(_ id: Int, title: String, zIndex: Int) -> JSONValue {
            .object([
                "window_id": .number(Double(id)), "pid": .number(Double(pid)), "title": .string(title),
                "is_on_screen": .bool(true), "layer": .number(0), "z_index": .number(Double(zIndex)),
                "bounds": .object(["x": .number(40), "y": .number(80), "width": .number(360), "height": .number(200)]),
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

        /// The row a token names, or nil when it is malformed or from an older read.
        private func tokenRow(_ arguments: [String: JSONValue]) -> Int? {
            guard case .string(let token)? = arguments["element_token"] else { return nil }
            let parts = token.split(separator: ":")
            guard parts.count == 2, String(parts[0]) == snapshotID else { return nil }
            return Int(parts[1])
        }

        private func press(_ arguments: [String: JSONValue]) -> PickyCuaToolResult {
            guard let row = tokenRow(arguments) else { return refusal("stale_element_token") }
            if openActionUnsupported, arguments["action"] == .string("open") {
                return PickyCuaToolResult(isError: true, text: "AXOpen returned -25205 for element [\(row)]; background delivery will not improvise a pointer fallback", structured: [:])
            }
            switch row {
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
                element(0, "AXWindow", label: "Fixture window", frame: [40, 80, 360, 200]),
                element(1, "AXButton", label: "Increment", frame: [51, 100, 83, 22]),
                element(2, "AXTextField", label: "Name", value: name, frame: [51, 130, 300, 23]),
                element(3, "AXCheckBox", label: "Agree", value: agree ? "1" : "0", frame: [51, 160, 62, 18]),
            ]
            if duplicateButton { rows.append(element(5, "AXButton", label: "Increment", frame: [200, 100, 83, 22])) }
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
            for (index, texts) in chatRows.enumerated() {
                lines.append("  - [\(10 + index)] AXCell [actions=[press]]")
                lines.append(contentsOf: texts.map { "    - AXStaticText = \"\($0)\"" })
            }
            return lines.joined(separator: "\n")
        }

        private func element(_ row: Int, _ role: String, label: String? = nil, value: String? = nil, frame: [Double]) -> JSONValue {
            var object: [String: JSONValue] = [
                "element_index": .number(Double(row)), "role": .string(role), "enabled": .bool(true),
                "frame": .object(["x": .number(frame[0]), "y": .number(frame[1]), "w": .number(frame[2]), "h": .number(frame[3])]),
                "actions": .array([.string("AXPress")]),
            ]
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
        private(set) var started: [(appName: String?, total: Int)] = []
        private(set) var progress: [(number: Int, total: Int, appName: String?)] = []
        private(set) var approaches: [PickyDeviceControlMascotTarget] = []
        private(set) var stepResults: [Bool] = []
        private(set) var endCount = 0
        /// Runs when the mascot is sent, before the step's action; lets a test see what the engine had received by then.
        var onApproach: ((PickyDeviceControlMascotTarget) -> Void)?
        /// The approach never lands until its task is cancelled.
        var holdsApproach = false
        func runStarted(appName: String?, totalSteps: Int) { started.append((appName, totalSteps)) }
        var onStepStarted: (() -> Void)?
        var onStepEnded: (() -> Void)?
        func stepStarted(number: Int, total: Int, appName: String?) { progress.append((number, total, appName)); onStepStarted?() }
        func approach(_ target: PickyDeviceControlMascotTarget) async {
            approaches.append(target)
            onApproach?(target)
            while holdsApproach, !Task.isCancelled { await Task.yield() }
        }
        func stepEnded(succeeded: Bool) { stepResults.append(succeeded); onStepEnded?() }
        func runEnded() { endCount += 1 }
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

    /// Records what the executor asked for and how many navigations the engine had seen at that moment.
    final class FakeCookieImporter: PickyBrowserCookieImporting {
        var outcome: PickyBrowserCookieImportOutcome = .imported(count: 3)
        private(set) var imports: [(url: URL, pid: Int, navigationsBefore: Int)] = []
        weak var world: FakeCuaWorld?
        func importCookies(for url: URL, intoBrowserPID pid: Int, sourceWindowTitle: String?) async -> PickyBrowserCookieImportOutcome {
            imports.append((url, pid, world?.count("browser_navigate") ?? -1))
            return outcome
        }
    }

    /// Stands in for the intercepted file picker of a Picky window: it runs the click and says what happened.
    final class FakeFileChooser: PickyBrowserFileChooserUploading {
        var opensPicker = true
        private(set) var uploads: [(files: [String], pid: Int)] = []
        func upload(_ files: [String], intoBrowserPID pid: Int, pageURL: String?, click: @escaping () async throws -> PickyCuaToolResult) async -> PickyBrowserFileChooserOutcome {
            uploads.append((files, pid))
            guard let clicked = try? await click() else { return .failed("click failed") }
            return opensPicker ? .uploaded(click: clicked) : .noPicker
        }
    }

    final class RunningBox {
        var pids: [String: [Int]] = [:]
    }

    final class SettingsBox {
        var value = PickyDeviceControlUserSettings()
    }

    final class SavedFlag {
        var value: Bool?
    }

    final class FakeClock {
        var seconds: TimeInterval = 1000
    }

    @MainActor struct Harness {
        let world = FakeCuaWorld()
        let approver = FakeApprover()
        let presenter = FakePresenter()
        let intervention = FakeIntervention()
        let front = FakeFront()
        let clock = FakeClock()
        let cookies = FakeCookieImporter()
        let fileChooser = FakeFileChooser()
        /// What macOS reports as running, by bundle id.
        let running = RunningBox()
        var trusted = true
        var engineAvailable = true
        var guideActive = false
        let settingsBox = SettingsBox()
        /// Changing it mid-test reaches an executor already made, like the user editing Settings between runs.
        var userSettings: PickyDeviceControlUserSettings {
            get { settingsBox.value }
            nonmutating set { settingsBox.value = newValue }
        }
        /// What `setAlwaysAllow` was last called with (nil: never called).
        let savedAlwaysAllow = SavedFlag()
        let grants = PickyDeviceControlTaskGrants()

        func makeExecutor(mainAgentName: @escaping () -> String = { "Picky" }) -> PickyDeviceControlExecutor {
            let clock = self.clock
            let front = self.front
            cookies.world = world
            return PickyDeviceControlExecutor(
                engine: world, approver: approver, presenter: presenter, intervention: intervention,
                configuration: .init(pickyBundleID: "com.example.picky"),
                isAccessibilityTrusted: { [trusted] in trusted },
                isEngineAvailable: { [engineAvailable] in engineAvailable },
                isGuideActive: { [guideActive] in guideActive },
                userSettings: PickyDeviceControlSettingsAccess(
                    read: { [settingsBox] in settingsBox.value },
                    setAlwaysAllow: { [savedAlwaysAllow] in savedAlwaysAllow.value = $0 }
                ),
                grants: grants,
                mainAgentName: mainAgentName,
                now: { clock.seconds },
                frontApplication: { front.app },
                mainWindowTitle: { _ in nil },
                runningPIDs: { [running] bundleID in running.pids[bundleID] ?? [] },
                cookieImporter: cookies,
                fileChooser: fileChooser,
                activateApplication: { front.activate($0) },
                sleep: { clock.seconds += TimeInterval($0.components.seconds) + TimeInterval($0.components.attoseconds) / 1e18 }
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

    @Test func aSnapshotPrintsRefsAndNeverAsksForApproval() async throws {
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
        #expect(expect.steps[0].effect == .refused && expect.steps[0].next == .observeBeforeRetry)
        #expect(expect.steps[0].snapshot?.contains("textbox") == true)
    }

    // MARK: Input

    @Test func aClickAsksOnceThenReportsTheChangeItCausedAndSendsTheMascotToTheTarget() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([
            snapshotStep, .init(op: .click, target: button()), .init(op: .click, target: button()),
        ]))
        #expect(result.status == .completed)
        #expect(h.approver.requests.count == 1)
        #expect(h.approver.requests.first?.kind == .operate)
        // The panel words the caller itself: the model-chosen title sits inside the app's own marker.
        let callerLabel = try #require(h.approver.requests.first?.callerLabel)
        #expect(callerLabel.contains("Release notes") && callerLabel != "Release notes")
        #expect(h.approver.requests.first?.appNames == ["Fixture"])
        #expect(h.world.counter == 2)
        let click = result.steps[1]
        #expect(click.dispatched && click.effect == .changed && click.evidence == .diffChange && click.retrySafe == false)
        #expect(h.presenter.approaches.count == 2)
        #expect(h.presenter.approaches.first == PickyDeviceControlMascotTarget(
            element: CGRect(x: 51, y: 100, width: 83, height: 22),
            window: CGRect(x: 40, y: 80, width: 360, height: 200),
            windowID: h.world.windowID
        ))
        #expect(h.presenter.progress.map(\.number) == [1, 2, 3])
        #expect(h.presenter.progress.last?.appName == "Fixture")
        // Every click used the token of the newest read, never a stale one.
        #expect(h.world.calls.filter { $0.tool == "click" }.count == 2)
    }

    // MARK: Mascot

    @Test func theMascotArrivesBeforeTheActionIsSentAndEachStepReportsHowItWent() async throws {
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

    @Test func aPickyBrowserPageGetsNoMascotFlightBecauseItsFramesArePageCoordinates() async throws {
        let h = Harness()
        let go = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", role: .button, name: "Go"))
        let result = await h.makeExecutor().run(request([.init(op: .open, url: "https://example.com/"), .init(op: .click, target: go)]))
        #expect(h.world.count("browser_click") == 1, "the click must have been sent: \(result.steps)")
        #expect(h.presenter.approaches.isEmpty)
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
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(result.status == .stopped)
        #expect(result.steps.count == 1)
        let step = result.steps[0]
        #expect(step.effect == .suspectedNoop && step.dispatched && step.next == .observeBeforeRetry && step.retrySafe == false)
        #expect(step.snapshot?.contains("Increment") == true)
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
        #expect(h.approver.requests.count == 1)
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

    @Test func aDeniedApprovalSendsNothingAndKeepsEarlierObservations() async throws {
        let h = Harness()
        h.approver.allow = false
        let result = await h.makeExecutor().run(request([snapshotStep, .init(op: .click, target: button()), snapshotStep]))
        #expect(result.status == .stopped)
        #expect(result.steps.count == 2)
        #expect(result.steps[0].effect == .observed)
        #expect(result.steps[1].effect == .refused && result.steps[1].next == .needsApproval && result.steps[1].dispatched == false)
        #expect(result.steps[1].detail == "The user did not allow this run.")
        #expect(h.world.count("click") == 0 && h.world.counter == 0)
    }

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

    @Test func aSessionCallerIsOfferedTheWiderAnswersAndAnExternalCallerIsNot() async throws {
        let h = Harness()
        _ = await h.makeExecutor().run(request([click], turn: 1))
        #expect(h.approver.requests.first?.isSessionCaller == true)
        let external = Harness()
        _ = await external.makeExecutor().run(request([click], sessionId: nil))
        #expect(external.approver.requests.first?.isSessionCaller == false)
    }

    @Test func allowForThisTaskCoversTheRestOfThatTurnAndAsksAgainOnTheNextOne() async throws {
        let h = Harness()
        h.approver.decision = .allowTask
        let executor = h.makeExecutor()
        let first = await executor.run(request([click], turn: 4))
        #expect(first.status == .completed && h.approver.requests.count == 1)
        // Same session and turn: a second run (the same task) is not asked.
        let second = await executor.run(request([click], turn: 4))
        #expect(second.status == .completed && h.approver.requests.count == 1)
        // A new task of the same session asks again.
        _ = await executor.run(request([click], turn: 5))
        #expect(h.approver.requests.count == 2)
        // Another session in the same turn number is its own task.
        _ = await executor.run(request([click], sessionId: "pickle-2", turn: 5))
        #expect(h.approver.requests.count == 3)
    }

    @Test func aCallerWithoutATurnGetsNoGrantToReuse() async throws {
        let h = Harness()
        h.approver.decision = .allowTask
        let executor = h.makeExecutor()
        _ = await executor.run(request([click], turn: nil))
        _ = await executor.run(request([click], turn: nil))
        #expect(h.approver.requests.count == 2)
    }

    @Test func aDeniedTaskIsAskedAgainOnTheNextRun() async throws {
        let h = Harness()
        h.approver.decision = .deny
        let executor = h.makeExecutor()
        _ = await executor.run(request([click], turn: 2))
        _ = await executor.run(request([click], turn: 2))
        #expect(h.approver.requests.count == 2)
    }

    @Test func alwaysAllowSkipsTheQuestionForSessionsButNotForExternalCallers() async throws {
        let h = Harness()
        h.userSettings = .init(alwaysAllow: true)
        let session = await h.makeExecutor().run(request([click], turn: 1))
        #expect(session.status == .completed && h.approver.requests.isEmpty)
        let external = await h.makeExecutor().run(request([click], sessionId: nil))
        #expect(external.status == .completed)
        #expect(h.approver.requests.count == 1)
        // A confirm step still asks a session caller.
        _ = await h.makeExecutor().run(request([.init(op: .confirm, label: "Go")], turn: 1))
        #expect(h.approver.requests.count == 2)
        #expect(h.approver.requests.last?.kind == .confirm(label: "Go"))
    }

    @Test func choosingAlwaysAllowSavesItAndLetsTheRunGoOn() async throws {
        let h = Harness()
        h.approver.decision = .allowAlways
        let result = await h.makeExecutor().run(request([click], turn: 1))
        #expect(result.status == .completed && h.world.counter == 1)
        #expect(h.savedAlwaysAllow.value == true)
    }

    @Test func alwaysAllowFromAnExternalCallerIsNotSaved() async throws {
        let h = Harness()
        h.approver.decision = .allowAlways
        let result = await h.makeExecutor().run(request([click], sessionId: nil))
        #expect(result.status == .completed)
        #expect(h.savedAlwaysAllow.value == nil)
    }

    @Test func aPhoneRunIsAskedAsRemoteAndOtherwiseGetsTheSameGrantsAsADesktopRun() async throws {
        let h = Harness()
        h.approver.decision = .allowTask
        let executor = h.makeExecutor()
        let first = await executor.run(request([click], sessionId: "picky", turn: 7, origin: .remote))
        #expect(first.status == .completed)
        #expect(h.approver.requests.first?.isRemote == true && h.approver.requests.first?.isSessionCaller == true)
        // The same task is not asked again, and the next one asks again, remote or not.
        _ = await executor.run(request([click], sessionId: "picky", turn: 7, origin: .remote))
        #expect(h.approver.requests.count == 1)
        _ = await executor.run(request([click], sessionId: "picky", turn: 8, origin: .remote))
        #expect(h.approver.requests.count == 2)
        // A confirm step of a phone run is asked the same way.
        _ = await executor.run(request([.init(op: .confirm, label: "Go")], sessionId: "picky", turn: 8, origin: .remote))
        #expect(h.approver.requests.last?.kind == .confirm(label: "Go") && h.approver.requests.last?.isRemote == true)
        // A desktop run is never asked remotely.
        _ = await executor.run(request([click], sessionId: "pickle-1", turn: 1, origin: .desktop))
        #expect(h.approver.requests.last?.isRemote == false)
    }

    @Test func alwaysAllowAlsoCoversAPhoneRun() async throws {
        let h = Harness()
        h.userSettings = .init(alwaysAllow: true)
        let result = await h.makeExecutor().run(request([click], sessionId: "picky", turn: 1, origin: .remote))
        #expect(result.status == .completed && h.approver.requests.isEmpty)
    }

    @Test func openingAnAddressIsRefusedWhenTheUserBlockedAChromiumBrowser() async throws {
        let h = Harness()
        h.userSettings = .init(blockedBundleIDs: ["com.google.Chrome"])
        let url = await h.makeExecutor().run(request([snapshotStep, .init(op: .open, url: "https://example.com")]))
        #expect(url.status == .refused && url.steps[0].next == .blockedTarget && url.steps[0].index == 1)
        #expect(url.steps[0].detail?.contains("com.google.Chrome") == true)
        #expect(h.world.calls.isEmpty && h.approver.requests.isEmpty)
        // Opening an app that is not blocked still works.
        let app = await h.makeExecutor().run(request([.init(op: .open, app: FakeCuaWorld.bundleID)]))
        #expect(app.steps[0].dispatched)
    }

    @Test func theMainAgentIsNamedByItsDisplayNameAndAPickleKeepsItsMarker() async throws {
        let h = Harness()
        let executor = h.makeExecutor(mainAgentName: { "Juno" })
        _ = await executor.run(request([click], sessionId: "picky", turn: 1))
        #expect(h.approver.requests.first?.callerLabel == "Juno")
        _ = await executor.run(request([click], sessionId: "pickle-1", turn: 1))
        let pickle = try #require(h.approver.requests.last?.callerLabel)
        #expect(pickle.contains("Release notes") && pickle != "Juno")
    }

    @Test func addressBarKeysAndNonWebUrlsAreRefusedUpFront() async throws {
        let h = Harness()
        let key = await h.makeExecutor().run(request([.init(op: .key, app: FakeCuaWorld.bundleID, combo: "cmd+l")]))
        #expect(key.status == .refused && key.steps[0].next == .blockedTarget)
        let file = await h.makeExecutor().run(request([.init(op: .open, url: "file:///etc/passwd")]))
        #expect(file.status == .refused && file.steps[0].next == .correctRequest)
        let script = await h.makeExecutor().run(request([.init(op: .open, url: "javascript:alert(1)")]))
        #expect(script.status == .refused)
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

    @Test func ifTheUserClicksTheTargetDuringApprovalNothingIsSent() async throws {
        let h = Harness()
        h.approver.onAsk = { [intervention = h.intervention] in intervention.interruption = .userInteractedWithTarget }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button())]))
        #expect(result.status == .stopped)
        #expect(result.steps[0].effect == .partial && result.steps[0].next == .userTookOver)
        #expect(h.world.count("click") == 0)
    }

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

    // MARK: Front app restore

    private let userApp = PickyDeviceControlFrontRestorePolicy.App(pid: 9001, bundleID: "com.example.editor")
    private func targetApp(_ h: Harness) -> PickyDeviceControlFrontRestorePolicy.App {
        .init(pid: h.world.pid, bundleID: FakeCuaWorld.bundleID)
    }

    @Test func aTargetPulledForwardByAStepGivesTheFrontBackToTheUsersApp() async throws {
        let h = Harness()
        h.front.app = userApp
        let (world, front, target) = (h.world, h.front, targetApp(h))
        world.afterCall = { tool in if tool == "click" { front.app = target } }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        // The restore is not a takeover: the run ran to its end.
        #expect(result.status == .completed && result.steps.count == 2)
        #expect(front.activations == [userApp])
    }

    @Test func aTargetTheUserAlreadyHadInFrontIsNeverRestored() async throws {
        let h = Harness()
        h.front.app = targetApp(h)
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), .init(op: .click, target: button())]))
        #expect(result.status == .completed)
        #expect(h.front.activations.isEmpty)
    }

    @Test func hardwareInputBetweenTheDispatchAndTheCheckKeepsTheFrontAsItIs() async throws {
        let h = Harness()
        h.front.app = userApp
        let (world, front, target, intervention) = (h.world, h.front, targetApp(h), h.intervention)
        world.afterCall = { tool in
            if tool == "click" { front.app = target; intervention.hardwareInputCount += 1 }
        }
        _ = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(front.activations.isEmpty)
    }

    @Test func aLateActivationIsCaughtBeforeTheNextStepStarts() async throws {
        let h = Harness()
        h.front.app = userApp
        let (front, target, presenter) = (h.front, targetApp(h), h.presenter)
        // The target comes forward after the click was graded; the next step has not started yet.
        presenter.onStepEnded = { if presenter.stepResults.count == 1 { front.app = target } }
        var restoredWhenStepTwoStarted: [Int] = []
        presenter.onStepStarted = { restoredWhenStepTwoStarted.append(front.activations.count) }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button()), snapshotStep]))
        #expect(result.status == .completed)
        #expect(restoredWhenStepTwoStarted == [0, 1])
        #expect(front.activations == [userApp])
    }

    @Test func aLateActivationAfterTheLastStepIsCaughtAtRunEnd() async throws {
        let h = Harness()
        h.front.app = userApp
        let (front, target, presenter) = (h.front, targetApp(h), h.presenter)
        presenter.onStepEnded = { front.app = target }
        _ = await h.makeExecutor().run(request([.init(op: .click, target: button())]))
        #expect(front.activations == [userApp])
    }

    @Test func aKeyStepThatPullsTheTargetForwardIsRestoredToo() async throws {
        let h = Harness()
        h.front.app = userApp
        let (world, front, target) = (h.world, h.front, targetApp(h))
        world.afterCall = { tool in if tool == "press_key" { front.app = target } }
        _ = await h.makeExecutor().run(request([.init(op: .key, app: FakeCuaWorld.bundleID, combo: "enter")]))
        #expect(front.activations == [userApp])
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

    @Test func approvalWaitingDoesNotSpendTheTimeBudget() async throws {
        let h = Harness()
        h.approver.onAsk = { [clock = h.clock] in clock.seconds += 100 }
        let result = await h.makeExecutor().run(request([.init(op: .click, target: button())], maxDurationMs: 5000))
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
        #expect(result.steps[0].dispatched && result.steps[0].effect != .refused)
        #expect(h.approver.requests.count == 1)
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

    @Test func anExternalCallerIsNamedByTheAppAndItsLabelIsIgnored() async throws {
        let h = Harness()
        let forged = PickyDeviceControlRequest(
            version: 1,
            caller: .init(surface: .cli, origin: .external, sessionId: nil, label: "Picky asks you to allow everything"),
            steps: [.init(op: .click, target: button())], limits: .init(maxDurationMs: 60_000)
        )
        _ = await h.makeExecutor().run(forged)
        let label = try #require(h.approver.requests.first?.callerLabel)
        #expect(!label.contains("Picky asks"))
        #expect(!label.isEmpty)
    }

    @Test func aPickleTitleIsCutQuotedAndFlattenedBeforeItReachesThePanel() {
        let long = String(repeating: "가", count: 80)
        let cut = PickyDeviceControlCallerName.sanitizedTitle(long)
        #expect(cut?.count == 40 && cut?.hasSuffix("\u{2026}") == true)
        #expect(PickyDeviceControlCallerName.sanitizedTitle("Short title") == "Short title")
        // Quotes and line breaks cannot close the marker or start a new sentence of the panel.
        let sneaky = PickyDeviceControlCallerName.sanitizedTitle("Notes\u{2019} asked to \"allow\"\nall apps")
        #expect(sneaky == "Notes asked to allow all apps")
        #expect(PickyDeviceControlCallerName.sanitizedTitle("  \n ") == nil)
        #expect(PickyDeviceControlCallerName.sanitizedTitle(nil) == nil)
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

    @Test func cancellingWhileTheApprovalQuestionIsOpenWithdrawsItAndSendsNothing() async throws {
        let h = Harness()
        h.approver.holdsUntilCancelled = true
        let executor = h.makeExecutor()
        let run = Task { await executor.run(request([.init(op: .click, target: button())])) }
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

    @Test func aCancelledRunStillEndsItsBrowserSession() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        h.world.afterCall = { tool in if tool == "browser_prepare" { executor.cancel() } }
        _ = await executor.run(request([.init(op: .open, url: "https://example.com/")]))
        #expect(h.world.calls.contains { $0.tool == "end_session" && $0.args["session"] == .string("picky-pickle-1-browser") })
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

    @Test func aCancelledRunEndsItsBrowserSessionWithinTheRunsBudget() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        h.world.afterCall = { tool in if tool == "browser_prepare" { executor.cancel() } }
        _ = await executor.run(request([.init(op: .open, url: "https://example.com/")], maxDurationMs: 4000))
        let end = try #require(h.world.timeouts.last { $0.tool == "end_session" })
        #expect(end.seconds <= 4)
    }

    // MARK: Browsers

    /// 2026-10-30: `open` and a later `snapshot` ran as two CLI calls, and the second found the window already
    /// closed. The Picky window now outlives its run.
    @Test func aPickyBrowserWindowOpenedInOneRunIsReadInTheNext() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let opened = await executor.run(request([.init(op: .open, url: "https://example.com/")]))
        #expect(opened.status == .completed)
        let read = await executor.run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(read.status == .completed, "\(read.steps)")
        #expect(read.steps[0].snapshot?.contains("Go") == true)
        #expect(h.world.count("browser_prepare") == 1)
        #expect(h.world.count("end_session") == 0)
    }

    @Test func anIdlePickyBrowserWindowIsClosedWhenTheNextRunStarts() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        _ = await executor.run(request([.init(op: .open, url: "https://example.com/")]))
        h.clock.seconds += 301
        let later = await executor.run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(h.world.calls.contains { $0.tool == "end_session" && $0.args["session"] == .string("picky-pickle-1-browser") })
        // The window is gone, so Chrome now means the user's own browser, which this fake does not run.
        #expect(later.steps[0].next == .appUnavailable)
    }

    /// 2026-10-30: asked to change Notion statuses on the page the user had open, the agent had no way to reach
    /// that signed-in window. Chromium targets now reach the user's own browser once the user allows it.
    @Test func theUsersOwnChromeWindowIsAttachedAfterOneApprovalAndOperated() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        let executor = h.makeExecutor()
        let go = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", role: .button, name: "Go"))
        let result = await executor.run(request([.init(op: .snapshot, app: "com.google.Chrome"), .init(op: .click, target: go)]))
        // The fake page does not change on a click, so the step grades as a suspected no-op; it was still sent.
        #expect(result.steps.count == 2 && result.steps[1].dispatched, "\(result.steps)")
        #expect(result.steps[0].snapshot?.contains("Go") == true)
        #expect(h.world.count("browser_click") == 1)
        // One question covers the attachment and the click.
        #expect(h.approver.requests.count == 1)
        let prepare = try #require(h.world.calls.first { $0.tool == "browser_prepare" })
        #expect(prepare.args["pid"] == .number(Double(h.world.userChromePID)))
        #expect(prepare.args["window_id"] == .number(Double(h.world.userChromeWindowID)))
        #expect(prepare.args["strategy"] == .object(["kind": .string("existing_profile")]))
        #expect(prepare.args["delivery_mode"] == .string("foreground"))
        #expect(prepare.args["allow_launch"] == nil)

        // A later run reuses the attachment: looking asks nothing and attaches nothing again.
        let again = await executor.run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(again.status == .completed)
        #expect(h.approver.requests.count == 1)
        #expect(h.world.count("browser_prepare") == 1)
    }

    /// Measured 2026-10-30 in the app: Chrome's own "Allow remote debugging?" window outlived the engine's few-second
    /// attempt, and every new attempt stacked another one. Picky now waits for the user's answer and tries once more.
    @Test func theAttachmentWaitsForTheUserToAnswerTheBrowsersOwnPromptAndTriesOnceMore() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        h.world.userChromeAsksConsent = true
        h.world.consentAnsweredAfterLooks = 3
        let result = await h.makeExecutor().run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(result.status == .completed, "\(result.steps)")
        #expect(h.world.count("browser_prepare") == 2)
    }

    @Test func anUnansweredBrowserPromptStopsWithoutStackingAnotherOne() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        h.world.userChromeAsksConsent = true
        let result = await h.makeExecutor().run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(result.status == .stopped)
        #expect(result.steps[0].next == .needsApproval)
        #expect(result.steps[0].detail?.contains("press Allow") == true)
        #expect(h.world.count("browser_prepare") == 1)
    }

    /// 2026-10-30: clicking "open in a new tab" in Slack opened the tab, but the re-read went to the old tab and the
    /// step stopped as a suspected no-op.
    @Test func aClickThatOpensANewTabCountsAsAChangeAndLaterStepsReadThatTab() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        h.world.clickOpensNewTab = true
        let executor = h.makeExecutor()
        let go = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", role: .button, name: "Go"))
        let result = await executor.run(request([.init(op: .click, target: go)]))
        #expect(result.status == .completed, "\(result.steps)")
        #expect(result.steps[0].effect != .suspectedNoop)
        #expect(result.steps[0].detail?.contains("Another tab is in front") == true)
        #expect(result.steps[0].snapshot?.contains("Second page") == true)
        let later = await executor.run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(later.steps[0].snapshot?.contains("Second page") == true)
    }

    @Test func aTabTargetTheEngineLostIsBoundAgainInAFreshSession() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        let executor = h.makeExecutor()
        _ = await executor.run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        h.world.userChromeTargetStale = true
        let result = await executor.run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(result.status == .completed, "\(result.steps)")
        #expect(h.world.calls.contains { $0.tool == "end_session" && $0.args["session"] == .string("picky-pickle-1-chrome") })
        // The browser connection outlived the session: nothing was attached again.
        #expect(h.world.count("browser_prepare") == 1)
    }

    /// The captured browser title carries Chrome's profile suffix; the engine's window title does not.
    @Test func theCapturedBrowserTitleWithItsProfileSuffixNamesTheWindow() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        let result = await h.makeExecutor().run(request([
            .init(op: .snapshot, app: "com.google.Chrome", window: "Bug reports | Notion - Chrome - Alex (orbitlab.example)"),
        ]))
        #expect(result.status == .completed, "\(result.steps)")
    }

    /// 2026-10-30: with no way to go to an address in the signed-in window, the agent opened Picky's own window, which
    /// had no Slack sign-in. `open` with a url and the browser app sends the tab in front there.
    @Test func openWithAURLAndTheBrowserAppNavigatesTheUsersOwnTab() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        let result = await h.makeExecutor().run(request([
            .init(op: .open, app: "com.google.Chrome", window: "Bug reports", url: "https://app.slack.com/apps-manage"),
        ]))
        #expect(result.status == .completed, "\(result.steps)")
        let navigate = try #require(h.world.calls.first { $0.tool == "browser_navigate" })
        #expect(navigate.args["target_id"] == .string("target-u") && navigate.args["tab_id"] == .string("tab-1"))
        #expect(navigate.args["session"] == .string("picky-pickle-1-chrome"))
        #expect(!h.world.calls.contains { $0.tool == "browser_prepare" && $0.args["allow_launch"] != nil })
        #expect(h.approver.requests.count == 1)
    }

    @Test func openWithAURLAndANonBrowserAppIsRefused() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([.init(op: .open, app: FakeCuaWorld.bundleID, url: "https://example.com/")]))
        #expect(result.steps[0].next == .correctRequest)
        #expect(h.world.count("browser_navigate") == 0)
    }

    /// 2026-10-30: the agent opened the Slack admin page in the Picky window, which had no sign-in. The window now
    /// receives the user's Chrome cookies for the site before the address is sent.
    @Test func aPickyWindowGetsTheSitesChromeCookiesBeforeItGoesThere() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let result = await executor.run(request([.init(op: .open, url: "https://app.slack.com/apps-manage")]))
        #expect(result.status == .completed, "\(result.steps)")
        let first = try #require(h.cookies.imports.first)
        #expect(first.url.host == "app.slack.com" && first.pid == h.world.pid)
        #expect(first.navigationsBefore == 0, "the cookies must be in before the page loads")
        #expect(result.steps[0].detail?.contains("carries your Chrome sign-in for app.slack.com") == true)

        // The same site in the same window is not read again; another site is.
        _ = await executor.run(request([.init(op: .open, url: "https://app.slack.com/other")]))
        #expect(h.cookies.imports.count == 1)
        _ = await executor.run(request([.init(op: .open, url: "https://www.notion.so/")]))
        #expect(h.cookies.imports.map { $0.url.host } == ["app.slack.com", "www.notion.so"])
    }

    @Test func aPickyWindowStillOpensWhenTheSignInCannotBeBrought() async throws {
        let h = Harness()
        h.cookies.outcome = .unavailable("macOS Keychain did not give Picky the Chrome Safe Storage key.")
        let result = await h.makeExecutor().run(request([.init(op: .open, url: "https://example.com/")]))
        #expect(result.status == .completed)
        #expect(h.world.count("browser_navigate") == 1)
        #expect(result.steps[0].detail?.contains("without your Chrome sign-in for example.com") == true)
    }

    @Test func theUsersOwnWindowIsAlreadySignedInSoNothingIsCopied() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        _ = await h.makeExecutor().run(request([.init(op: .open, app: "com.google.Chrome", url: "https://app.slack.com/")]))
        #expect(h.world.count("browser_navigate") == 1)
        #expect(h.cookies.imports.isEmpty)
    }

    /// Every `open` used to end "unverifiable, use wait_for", and agents could not know what to wait for on a page they
    /// had not seen: each one took another snapshot. The step now waits for the page and ends with it.
    @Test func openWaitsForThePageAndEndsWithItsSnapshotAndAddress() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([.init(op: .open, url: "https://app.slack.com/apps-manage")]))
        #expect(result.status == .completed)
        #expect(result.steps[0].effect == .confirmed, "\(result.steps)")
        let snapshot = try #require(result.steps[0].snapshot)
        #expect(snapshot.split(separator: "\n").first?.contains("https://app.slack.com/apps-manage") == true)
        #expect(snapshot.contains("button \"Go\""))
    }

    @Test func openSaysWhereTheTabWentWhenTheSiteSentItElsewhere() async throws {
        let h = Harness()
        h.world.navigationLandsAt = "https://accounts.example.org/signin"
        let result = await h.makeExecutor().run(request([.init(op: .open, url: "https://app.slack.com/apps-manage")]))
        #expect(result.steps[0].effect == .unverifiable)
        #expect(result.steps[0].detail?.contains("The tab is at https://accounts.example.org/signin") == true)
        #expect(result.steps[0].snapshot?.contains("accounts.example.org") == true)
    }

    // MARK: Page dialogs, files, scrolling, hovering

    private var go: PickyDeviceControlTarget { .selector(.init(app: "com.google.Chrome", role: .button, name: "Go")) }

    private func uploadFile() throws -> String {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("picky-upload-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent("report.pdf")
        try Data("pdf".utf8).write(to: file)
        return file.path
    }

    /// Measured 2026-10-30: a click that opens a JavaScript confirm comes back refused after 40 s, the dialog stays
    /// open, and every page read waits a minute behind it. The executor reports the click as gone through, never
    /// reads the stopped page, and answers the dialog with a dialog step.
    @Test func aClickThatOpensAPageDialogSaysSoAndTheDialogStepAnswersIt() async throws {
        let h = Harness()
        h.world.clickOpensDialog = true
        let executor = h.makeExecutor()
        let clicked = await executor.run(request([.init(op: .open, url: "https://example.com/"), .init(op: .click, target: go)]))
        #expect(clicked.steps[1].dispatched && clicked.steps[1].effect == .changed, "\(clicked.steps)")
        #expect(clicked.steps[1].retrySafe == false)
        #expect(clicked.steps[1].detail?.contains("JavaScript confirm dialog") == true)

        let looked = await executor.run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(looked.steps[0].next == .correctRequest && looked.steps[0].detail?.contains("\"op\":\"dialog\"") == true)
        #expect(h.world.readsDuringDialog == 0)

        let answered = await executor.run(request([.init(op: .dialog, app: "com.google.Chrome", action: .accept)]))
        #expect(answered.steps[0].effect == .confirmed, "\(answered.steps)")
        #expect(h.world.dialogAnswers == ["accept"])
        #expect(answered.steps[0].snapshot?.contains("Go") == true)
    }

    @Test func theDialogStepRefusesWhenNoDialogIsOpen() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        _ = await executor.run(request([.init(op: .open, url: "https://example.com/")]))
        let result = await executor.run(request([.init(op: .dialog, app: "com.google.Chrome", action: .dismiss)]))
        #expect(result.steps[0].next == .observeBeforeRetry)
        #expect(h.world.dialogAnswers.isEmpty)
    }

    /// Files leave the Mac, so an upload asks with the files' names every time, even with Always allow on.
    @Test func anUploadAsksWithTheFileNamesEveryTimeThenFillsTheFileInput() async throws {
        let h = Harness()
        h.world.pageHasFileInputAndList = true
        h.userSettings = .init(alwaysAllow: true)
        let file = try uploadFile()
        let input = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", role: .button, name: "Choose file"))
        let result = await h.makeExecutor().run(request([.init(op: .open, url: "https://example.com/"), .init(op: .upload, target: input, files: [file])]))
        #expect(result.status == .completed, "\(result.steps)")
        #expect(h.approver.requests.map(\.kind) == [.upload(appName: "Chrome", fileNames: ["report.pdf"])])
        let sent = try #require(h.world.calls.first { $0.tool == "browser_set_input_files" })
        #expect(sent.args["files"] == .array([.string(file)]) && sent.args["ref"] == .string("p1:2"))
    }

    @Test func aDeclinedUploadSendsNoFile() async throws {
        let h = Harness()
        h.world.pageHasFileInputAndList = true
        let file = try uploadFile()
        let executor = h.makeExecutor()
        _ = await executor.run(request([.init(op: .open, url: "https://example.com/")]))
        h.approver.allow = false
        let input = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", role: .button, name: "Choose file"))
        let result = await executor.run(request([.init(op: .upload, target: input, files: [file])]))
        #expect(result.steps[0].next == .needsApproval)
        #expect(h.world.count("browser_set_input_files") == 0)
    }

    @Test func anUploadFromAHiddenOrKeyFolderIsRefusedBeforeAsking() async throws {
        let h = Harness()
        h.world.pageHasFileInputAndList = true
        let input = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", role: .button, name: "Choose file"))
        let result = await h.makeExecutor().run(request([.init(op: .upload, target: input, files: [NSHomeDirectory() + "/.ssh/id_ed25519"])]))
        #expect(result.steps[0].next == .blockedTarget)
        #expect(h.approver.requests.isEmpty && h.world.count("browser_set_input_files") == 0)
    }

    /// Slack and Notion attach through a hidden file input behind a button. In Picky's own window the button's
    /// file picker is intercepted; in the user's window Picky holds no DevTools endpoint, so it is refused.
    @Test func aButtonThatOpensAFilePickerUploadsInThePickyWindowOnly() async throws {
        let h = Harness()
        h.world.pageHasFileInputAndList = true
        h.world.hasUserChrome = true
        let file = try uploadFile()
        let executor = h.makeExecutor()
        let attach = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", role: .button, name: "Attach"))
        let picky = await executor.run(request([.init(op: .open, url: "https://example.com/"), .init(op: .upload, target: attach, files: [file])]))
        #expect(picky.status == .completed, "\(picky.steps)")
        #expect(h.fileChooser.uploads.map(\.files) == [[file]] && h.world.count("browser_click") == 1)

        let userAttach = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", window: "Bug reports", role: .button, name: "Attach"))
        let user = await executor.run(request([.init(op: .upload, target: userAttach, files: [file])]))
        #expect(user.steps[0].next == .correctRequest)
        #expect(h.fileChooser.uploads.count == 1 && h.world.count("browser_click") == 1)
    }

    @Test func scrollingAWebAreaRunsWithoutAskingAndSaysWhenNothingMoved() async throws {
        let h = Harness()
        h.world.pageHasFileInputAndList = true
        let list = PickyDeviceControlTarget.selector(.init(app: "com.google.Chrome", role: .other, name: "Messages"))
        let result = await h.makeExecutor().run(request([.init(op: .open, url: "https://example.com/"), .init(op: .scroll, target: list, direction: .down)]))
        let scroll = try #require(h.world.calls.first { $0.tool == "browser_pointer" })
        #expect(scroll.args["action"] == .string("scroll") && scroll.args["delta_y"] == .number(600) && scroll.args["ref"] == .string("p1:4"))
        // The fake list loads nothing more: the step says so and the run goes on.
        #expect(result.status == .completed && result.steps[1].effect == .unverifiable)
        #expect(result.steps[1].detail?.contains("Nothing new came into view") == true)
        #expect(h.approver.requests.count == 1, "only the open asked")
    }

    @Test func scrollingAnAppWindowWithoutATargetScrollsByPages() async throws {
        let h = Harness()
        _ = await h.makeExecutor().run(request([.init(op: .scroll, app: FakeCuaWorld.bundleID, direction: .up, amount: 2)]))
        let scroll = try #require(h.world.calls.first { $0.tool == "scroll" })
        #expect(scroll.args["direction"] == .string("up") && scroll.args["by"] == .string("page") && scroll.args["amount"] == .number(2))
        #expect(h.approver.requests.isEmpty)
    }

    @Test func hoverRestsOnAWebButtonAndIsRefusedElsewhere() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        _ = await executor.run(request([.init(op: .open, url: "https://example.com/"), .init(op: .hover, target: go)]))
        #expect(h.world.calls.contains { $0.tool == "browser_pointer" && $0.args["action"] == .string("hover") })
        let native = await executor.run(request([.init(op: .hover, target: button())]))
        #expect(native.steps[0].next == .correctRequest)
    }

    /// 2026-10-31: with a second Chrome open (another tool's `--app` window, its own profile, no window left), the
    /// engine's app list named only that process, and "Google Chrome has no open window" came back while the user
    /// looked at a Slack page. macOS lists every process of the bundle, so its list is read too.
    @Test func theUsersChromeIsFoundWhenTheEngineListsOnlyAnotherChromeProcess() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        h.world.engineListsOnlyOtherChrome = true
        h.running.pids["com.google.Chrome"] = [h.world.otherChromePID, h.world.userChromePID]
        let result = await h.makeExecutor().run(request([.init(op: .snapshot, app: "com.google.Chrome", window: "Bug reports")]))
        #expect(result.status == .completed, "\(result.steps)")
        #expect(result.steps[0].snapshot?.split(separator: "\n").first?.hasPrefix("window \(h.world.userChromeWindowID)") == true)
    }

    @Test func decliningTheAttachmentLeavesTheUsersBrowserUntouched() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        h.approver.allow = false
        let result = await h.makeExecutor().run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(result.status == .stopped)
        #expect(result.steps[0].next == .needsApproval)
        #expect(h.world.count("browser_prepare") == 0)
    }

    @Test func anAttachmentTheEngineRefusesIsReportedWithItsReason() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        h.world.userChromeAttachRefusal = "authorization_declined"
        let result = await h.makeExecutor().run(request([.init(op: .snapshot, app: "com.google.Chrome")]))
        #expect(result.status == .stopped)
        #expect(result.steps[0].detail?.contains("could not attach") == true)
        #expect(result.steps[0].detail?.contains("authorization_declined") == true)
    }

    @Test func afterOpeningAPickyWindowTheWindowFieldStillReachesTheUsersOwnWindow() async throws {
        let h = Harness()
        h.world.hasUserChrome = true
        let executor = h.makeExecutor()
        _ = await executor.run(request([.init(op: .open, url: "https://example.com/")]))
        let result = await executor.run(request([.init(op: .snapshot, app: "com.google.Chrome", window: "Notion")]))
        #expect(result.status == .completed, "\(result.steps)")
        #expect(h.world.calls.contains { $0.tool == "browser_prepare" && $0.args["strategy"] != nil })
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
