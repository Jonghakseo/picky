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
        var gate: (() async -> Void)?
        var transportFailureOnTool: String?
        /// Runs after a call is recorded and before it answers; lets a test act "while" the call is in flight.
        var afterCall: ((String) -> Void)?

        func count(_ tool: String) -> Int { calls.filter { $0.tool == tool }.count }

        func call(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult {
            calls.append((tool, arguments))
            afterCall?(tool)
            if tool == "start_session", let gate { await gate() }
            if transportFailureOnTool == tool { throw PickyCuaDriverError.connectionFailed("gone") }
            switch tool {
            case "start_session", "end_session":
                return ok([:])
            case "list_apps":
                return ok(["apps": .array([.object([
                    "bundle_id": .string(Self.bundleID), "name": .string("Fixture"), "pid": .number(Double(pid)), "running": .bool(true),
                ])])])
            case "list_windows":
                return ok(["windows": .array([.object([
                    "window_id": .number(Double(windowID)), "pid": .number(Double(pid)), "title": .string("Fixture window"),
                    "is_on_screen": .bool(true), "layer": .number(0), "z_index": .number(1),
                    "bounds": .object(["x": .number(40), "y": .number(80), "width": .number(360), "height": .number(200)]),
                ])])])
            case "get_window_state":
                snapshotCounter += 1
                return ok([
                    "snapshot_id": .string(snapshotID), "window_title": .string("Fixture window"), "truncated": .bool(false),
                    "elements": .array(elements),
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
            case "press_key", "hotkey", "invoke_menu":
                counter += 1
                return ok(["effect": .string("unverifiable")])
            default:
                return refusal("unknown_tool")
            }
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
            switch row {
            case 1, 5:
                if buttonChangesWindow { counter += 1 }
            case 3:
                agree.toggle()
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
                element(4, "AXStaticText", value: "count=\(counter)", frame: [51, 190, 100, 16]),
            ]
            if duplicateButton { rows.append(element(5, "AXButton", label: "Increment", frame: [200, 100, 83, 22])) }
            return rows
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
        var allow = true
        var onAsk: (() -> Void)?
        private(set) var requests: [PickyDeviceControlApprovalRequest] = []
        func requestApproval(_ request: PickyDeviceControlApprovalRequest) async -> Bool {
            requests.append(request)
            onAsk?()
            return allow
        }
    }

    final class FakePresenter: PickyDeviceControlPresenting {
        private(set) var started: [(appName: String?, total: Int)] = []
        private(set) var progress: [(number: Int, total: Int, appName: String?)] = []
        private(set) var highlights: [CGRect] = []
        private(set) var endCount = 0
        func runStarted(appName: String?, totalSteps: Int) { started.append((appName, totalSteps)) }
        func stepStarted(number: Int, total: Int, appName: String?) { progress.append((number, total, appName)) }
        func highlight(frame: CGRect) { highlights.append(frame) }
        func runEnded() { endCount += 1 }
    }

    final class FakeIntervention: PickyDeviceControlIntervening {
        var interruption: PickyDeviceControlInterruption?
        private(set) var begins = 0
        private(set) var ends = 0
        private(set) var watchedPIDs: Set<Int> = []
        func begin() { begins += 1; interruption = nil }
        func end() { ends += 1 }
        func watch(pids: Set<Int>, frames: [CGRect]) { watchedPIDs = pids }
        func suppressActivations(for seconds: TimeInterval) {}
    }

    final class FakeClock {
        var seconds: TimeInterval = 1000
    }

    @MainActor struct Harness {
        let world = FakeCuaWorld()
        let approver = FakeApprover()
        let presenter = FakePresenter()
        let intervention = FakeIntervention()
        let clock = FakeClock()
        var trusted = true
        var engineAvailable = true

        func makeExecutor() -> PickyDeviceControlExecutor {
            let clock = self.clock
            return PickyDeviceControlExecutor(
                engine: world, approver: approver, presenter: presenter, intervention: intervention,
                configuration: .init(pickyBundleID: "com.example.picky"),
                isAccessibilityTrusted: { [trusted] in trusted },
                isEngineAvailable: { [engineAvailable] in engineAvailable },
                now: { clock.seconds },
                sleep: { clock.seconds += TimeInterval($0.components.seconds) + TimeInterval($0.components.attoseconds) / 1e18 }
            )
        }
    }

    private func request(_ steps: [PickyDeviceControlStep], maxDurationMs: Int = 60_000) -> PickyDeviceControlRequest {
        PickyDeviceControlRequest(
            version: 1,
            caller: .init(surface: .cli, origin: .desktop, sessionId: "pickle-1", label: "Release notes"),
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

    @Test func aClickAsksOnceThenReportsTheChangeItCausedAndRingsTheTarget() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([
            snapshotStep, .init(op: .click, target: button()), .init(op: .click, target: button()),
        ]))
        #expect(result.status == .completed)
        #expect(h.approver.requests.count == 1)
        #expect(h.approver.requests.first?.kind == .operate)
        #expect(h.approver.requests.first?.callerLabel == "Release notes")
        #expect(h.approver.requests.first?.appNames == ["Fixture"])
        #expect(h.world.counter == 2)
        let click = result.steps[1]
        #expect(click.dispatched && click.effect == .changed && click.evidence == .diffChange && click.retrySafe == false)
        #expect(h.presenter.highlights.count == 2)
        #expect(h.presenter.highlights.first == CGRect(x: 51, y: 100, width: 83, height: 22))
        #expect(h.presenter.progress.map(\.number) == [1, 2, 3])
        #expect(h.presenter.progress.last?.appName == "Fixture")
        // Every click used the token of the newest read, never a stale one.
        #expect(h.world.calls.filter { $0.tool == "click" }.count == 2)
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

    // MARK: Gates

    @Test func aDeniedApprovalSendsNothingAndKeepsEarlierObservations() async throws {
        let h = Harness()
        h.approver.allow = false
        let result = await h.makeExecutor().run(request([snapshotStep, .init(op: .click, target: button()), snapshotStep]))
        #expect(result.status == .stopped)
        #expect(result.steps.count == 2)
        #expect(result.steps[0].effect == .observed)
        #expect(result.steps[1].effect == .refused && result.steps[1].next == .needsApproval && result.steps[1].dispatched == false)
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

    @Test func ifTheUserTakesTheAppDuringApprovalNothingIsSent() async throws {
        let h = Harness()
        h.approver.onAsk = { [intervention = h.intervention] in intervention.interruption = .userActivatedTarget }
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
}
