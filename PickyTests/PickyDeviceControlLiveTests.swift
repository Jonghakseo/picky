import AppKit
import Foundation
import Testing
@testable import Picky

/// Live smoke against a real Cua Driver binary. Skipped unless `PICKY_LIVE_CUA_DRIVER` names one
/// (pass it as `TEST_RUNNER_PICKY_LIVE_CUA_DRIVER=...` to xcodebuild). It acts only on the PoC
/// fixture app (tools/ax-control-poc/fixture-app.swift built as a bundle with the identifier
/// `day.picky.devctl.fixture`), never on the user's apps. Results go to `PICKY_LIVE_RESULTS`.
/// Talks to a Cua daemon somebody else started (one that holds the Accessibility grant the test host lacks).
private final class ExternalDaemonEngine: PickyCuaDriverCalling {
    let client: PickyCuaDriverClient
    init(socketPath: String) { client = PickyCuaDriverClient(socketPath: socketPath) }
    func call(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult {
        try await client.call(tool, arguments: arguments, timeout: timeout)
    }
}

/// The live engine, recording every `bring_to_front` the executor sends: the app it names and the app in front then.
/// With `pullsForwardOnClick`, the engine brings the clicked app forward right after the click, standing in for an app
/// that pulls itself to the front after Picky's input: macOS ignores the fixture's own `NSApp.activate` from behind.
@MainActor
private final class FrontRecordingEngine: PickyCuaDriverCalling {
    let base: ExternalDaemonEngine
    var pullsForwardOnClick = false
    private(set) var bringToFront: [(app: String, frontThen: String)] = []
    init(_ base: ExternalDaemonEngine) { self.base = base }

    nonisolated func call(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult {
        if tool == "bring_to_front" { await record(arguments["pid"]?.intValue) }
        let result = try await base.call(tool, arguments: arguments, timeout: timeout)
        if tool == "click", await pullsForwardOnClick, let pid = arguments["pid"], let window = arguments["window_id"] {
            _ = try? await base.call("bring_to_front", arguments: ["pid": pid, "window_id": window, "session": arguments["session"] ?? .null], timeout: 5)
        }
        return result
    }

    private func record(_ pid: Int?) {
        let app = pid.flatMap { NSRunningApplication(processIdentifier: pid_t($0))?.bundleIdentifier } ?? "?"
        bringToFront.append((app, NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?"))
    }
}

/// Records who is in front each time the executor looks, and every restore it asks macOS for (when the engine could not
/// put the app back). With `restores` the activation is real (what production does outside tests).
@MainActor
private final class LiveFrontRecorder {
    var reads: [String] = []
    var restoreRequests: [String] = []
    /// The front app at the moment the executor asked for a restore, i.e. right after the click's own effect.
    var frontAtRestore: [String] = []
    private let restores: Bool
    init(restores: Bool) { self.restores = restores }

    func frontApplication() -> PickyDeviceControlFrontRestorePolicy.App? {
        let app = PickyDeviceControlSystem.frontApplication()
        reads.append(app?.bundleID ?? "?")
        return app
    }

    func activate(_ app: PickyDeviceControlFrontRestorePolicy.App) {
        restoreRequests.append(app.bundleID ?? "?")
        frontAtRestore.append(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?")
        if restores { _ = NSRunningApplication(processIdentifier: pid_t(app.pid))?.activate(options: []) }
    }
}

@Suite(.serialized)
@MainActor
struct PickyDeviceControlLiveTests {
    private static let environment = ProcessInfo.processInfo.environment
    private static let driverPath = environment["PICKY_LIVE_CUA_DRIVER"]
    private static let socketPath = environment["PICKY_LIVE_CUA_SOCKET"]
    /// Set to 1 after the shell has put the fixture in front (the test must not do it for the A1 check).
    private static let fixtureInFront = environment["PICKY_LIVE_FIXTURE_IN_FRONT"] == "1"
    /// Bundle id of the holder app (tools/ax-control-poc/holder-app.swift) for the front-app restore check.
    private static let holderBundleID = environment["PICKY_LIVE_HOLDER"]

    /// What macOS says about the user, fixed for a test: someone just used the Mac, or nobody has for ten minutes. A VM
    /// reached over SSH has had no hardware input since it booted, so its own reading depends on how long it has been up.
    private static func presence(away: Bool) -> PickyDeviceControlExecutorTests.FakePresence {
        let presence = PickyDeviceControlExecutorTests.FakePresence()
        presence.now = { ProcessInfo.processInfo.systemUptime }
        presence.lastHardwareEventAt = ProcessInfo.processInfo.systemUptime - (away ? 600 : 1)
        return presence
    }

    private func request(_ steps: [PickyDeviceControlStep]) -> PickyDeviceControlRequest {
        PickyDeviceControlRequest(
            version: 1, caller: .init(surface: .cli, origin: .desktop, sessionId: "live-smoke", label: "Live smoke"),
            steps: steps, limits: .init(maxDurationMs: 60_000)
        )
    }

    /// The engine process the app owns: it starts on demand, writes the privacy config, opens no
    /// internet sockets, and leaves nothing behind. Embedded Cua reports the host's TCC grants, so
    /// this check does not need (and a test host does not have) Accessibility.
    @Test(.enabled(if: PickyDeviceControlLiveTests.driverPath != nil))
    func theEngineProcessStartsOnDemandAndStopsClean() async throws {
        let driver = try #require(Self.driverPath)
        let support = FileManager.default.temporaryDirectory.appendingPathComponent("picky-live-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: support) }
        let process = PickyCuaDriverProcess(locate: { URL(fileURLWithPath: driver) }, supportRoot: support, hostBundleID: "com.example.picky.livetest", idleTimeout: 60)
        #expect(!process.isRunning)
        var report: [String: Any] = [:]

        let permissions = try await process.call("check_permissions", arguments: [:], timeout: 20)
        report["checkPermissions"] = permissions.structured.mapValues(\.foundationObject)
        let pid = try #require(process.processIdentifier)
        let socket = try #require(process.socketPath)
        report["driverPID"] = Int(pid)
        report["socket"] = socket
        report["telemetryConfig"] = (try? String(contentsOf: support.appendingPathComponent("cua/config.json"), encoding: .utf8)) ?? "missing"
        let lsof = Process()
        lsof.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        lsof.arguments = ["-a", "-n", "-P", "-p", String(pid), "-i"]
        let pipe = Pipe()
        lsof.standardOutput = pipe
        lsof.standardError = FileHandle.nullDevice
        try lsof.run()
        lsof.waitUntilExit()
        report["lsofInternet"] = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        let environmentDump = Process()
        environmentDump.executableURL = URL(fileURLWithPath: "/bin/ps")
        environmentDump.arguments = ["-E", "-ww", "-p", String(pid)]
        let envPipe = Pipe()
        environmentDump.standardOutput = envPipe
        try environmentDump.run()
        environmentDump.waitUntilExit()
        let psText = String(decoding: envPipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        report["childEnvironmentHasPrivacySwitches"] = ["DO_NOT_TRACK=1", "CUA_DRIVER_RS_TELEMETRY_ENABLED=false", "CUA_DRIVER_RS_UPDATE_CHECK=false", "CUA_DRIVER_EMBEDDED=1"].allSatisfy(psText.contains)

        process.stop()
        try await Task.sleep(for: .milliseconds(500))
        report["runningAfterStop"] = process.isRunning
        report["socketExistsAfterStop"] = FileManager.default.fileExists(atPath: socket)
        try writeReport(report, suffix: "-process")
        #expect(report["lsofInternet"] as? String == "")
        #expect(!process.isRunning && !FileManager.default.fileExists(atPath: socket))
        #expect(report["childEnvironmentHasPrivacySwitches"] as? Bool == true)
    }

    /// The executor against a real daemon, acting only on the fixture app.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil))
    func operatesTheFixtureAppInTheBackgroundThroughARealDaemon() async throws {
        let engine = ExternalDaemonEngine(socketPath: try #require(Self.socketPath))
        let fixture = "day.picky.devctl.fixture"
        let approver = PickyDeviceControlExecutorTests.FakeApprover()
        let presenter = PickyDeviceControlExecutorTests.FakePresenter()
        let executor = PickyDeviceControlExecutor(
            engine: engine, approver: approver, presenter: presenter, intervention: PickyDeviceControlExecutorTests.FakeIntervention(),
            isAccessibilityTrusted: { true }, isEngineAvailable: { true }, presence: Self.presence(away: false)
        )
        var report: [String: Any] = [:]
        let frontBefore = NSWorkspace.shared.frontmostApplication?.bundleIdentifier

        // Read-only: Finder has no window here, which must end as a clear refusal; the fixture reads fine.
        let finder = await executor.run(request([.init(op: .snapshot, app: "com.apple.finder")]))
        report["finderSnapshot"] = try finder.jsonValue().foundationObject

        let nameBox = PickyDeviceControlTarget.selector(.init(app: fixture, window: "AXPOC Native", role: .textbox, name: "Name"))
        let reading = await executor.run(request([
            .init(op: .snapshot, app: fixture, window: "AXPOC Native"),
            .init(op: .read, target: nameBox),
            .init(op: .expect, target: .selector(.init(app: fixture, window: "AXPOC Native", role: .button, name: "Increment"))),
        ]))
        report["readOnly"] = try reading.jsonValue().foundationObject
        #expect(reading.status == .completed)
        #expect(approver.requests.isEmpty)

        // Input on the fixture only.
        let native = { (role: PickyDeviceControlRole, name: String) in
            PickyDeviceControlTarget.selector(.init(app: fixture, window: "AXPOC Native", role: role, name: name))
        }
        // The popup goes last: since Cua 0.74 (trycua/cua#9263) a popup in a background app is chosen without opening its
        // menu, and where that does not take the engine refuses rather than raise the window over the user's, which ends
        // the run while the user uses the Mac (design 8.7, 8.5.6). Up to 0.83 a press in the same app could cause that
        // refusal (trycua/cua#9823); this order chose the popup on 0.77.0 and 0.84.0 alike (VM 2026-12-22).
        let acting = await executor.run(request([
            .init(op: .set, target: native(.checkbox, "Agree"), checked: true),
            .init(op: .set, target: native(.textbox, "Name"), value: "홍길동"),
            .init(op: .menu, app: fixture, path: ["Fixture", "Do Thing"]),
            .init(op: .click, target: native(.button, "Increment")),
            .init(op: .set, target: native(.combobox, "Plan"), value: "Pro"),
        ]))
        report["input"] = try acting.jsonValue().foundationObject
        report["approvalRequests"] = approver.requests.count
        report["mascotApproaches"] = presenter.approaches.count
        report["frontBefore"] = frontBefore ?? ""
        report["frontAfter"] = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
        try writeReport(report, suffix: "-executor")
        #expect(acting.steps.prefix(2).allSatisfy { $0.effect == .confirmed && $0.evidence == .verifiedChange })
        // The menu item's effect shows in the window on some runs (`changed`, VM 2026-12-19) and not on others (`unverifiable`).
        #expect(acting.steps.count == 5 && [.unverifiable, .changed].contains(acting.steps[2].effect))
        let popup = acting.steps.last
        let popupChosen = popup?.effect == .confirmed
        #expect(popupChosen || (popup?.effect == .refused && popup?.next == .needsTakeover && popup?.dispatched == false))
        #expect(approver.requests.isEmpty)
        if let logPath = Self.environment["PICKY_LIVE_FIXTURE_LOG"], let log = try? String(contentsOfFile: logPath, encoding: .utf8) {
            let state = log.split(separator: "\n").last { $0.hasPrefix("native ") }.map(String.init) ?? ""
            report["fixtureFinalState"] = state
            #expect(state.contains("agree=true") && state.contains("name=홍길동") && state.contains(popupChosen ? "plan=Pro" : "plan=Free") && state.contains("menu=1") && state.contains("count=1"))
            try writeReport(report, suffix: "-executor")
        }
        #expect(report["frontBefore"] as? String == report["frontAfter"] as? String)
    }

    /// The position fallback against a real daemon: a picture of the fixture's native window at one pixel per point,
    /// and a pixel click on its Increment button found through the snapshot's frames, sent in the background.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil))
    func clicksTheFixtureByPositionAndSavesAPictureThroughARealDaemon() async throws {
        let engine = ExternalDaemonEngine(socketPath: try #require(Self.socketPath))
        let fixture = "day.picky.devctl.fixture"
        let executor = PickyDeviceControlExecutor(
            engine: engine, approver: PickyDeviceControlExecutorTests.FakeApprover(), presenter: PickyDeviceControlExecutorTests.FakePresenter(),
            intervention: PickyDeviceControlExecutorTests.FakeIntervention(), isAccessibilityTrusted: { true }, isEngineAvailable: { true },
            presence: Self.presence(away: false)
        )
        func count() -> Int? {
            guard let path = Self.environment["PICKY_LIVE_FIXTURE_LOG"], let log = try? String(contentsOfFile: path, encoding: .utf8),
                  let line = log.split(separator: "\n").last(where: { $0.hasPrefix("native ") }),
                  let range = line.range(of: #"count=(\d+)"#, options: .regularExpression) else { return nil }
            return Int(line[range].dropFirst("count=".count))
        }
        var report: [String: Any] = [:]
        let frontBefore = frontBundleID()
        let countBefore = count()

        let shot = await executor.run(request([.init(op: .screenshot, app: fixture, window: "AXPOC Native")]))
        report["screenshot"] = try shot.jsonValue().foundationObject
        #expect(shot.status == .completed)
        let path = try #require(shot.steps.first?.imagePath)
        let image = try #require(NSImage(contentsOfFile: path)?.representations.first)
        report["imagePixels"] = "\(image.pixelsWide)x\(image.pixelsHigh)"

        let look = await executor.run(request([.init(op: .snapshot, app: fixture, window: "AXPOC Native", query: "Increment", frames: true)]))
        let text = try #require(look.steps.first?.snapshot)
        report["frames"] = text
        let header = try #require(text.split(separator: "\n").first)
        // The picture's pixels are the window's points, as the snapshot's header gives them.
        #expect(header.hasSuffix(" \(image.pixelsWide)x\(image.pixelsHigh)"))
        let row = try #require(text.split(separator: "\n").first { $0.contains("button \"Increment\"") })
        let ref = try #require(row.split(separator: " ").first.map(String.init))

        let click = await executor.run(request([.init(op: .pointer, target: .ref(ref))]))
        report["pointer"] = try click.jsonValue().foundationObject
        try await Task.sleep(for: .milliseconds(400))
        report["countBefore"] = countBefore ?? -1
        report["countAfter"] = count() ?? -1
        report["frontBefore"] = frontBefore
        report["frontAfter"] = frontBundleID()
        try writeReport(report, suffix: "-pointer")
        #expect(click.steps.first?.dispatched == true && click.steps.first?.effect != .refused)
        if let countBefore { #expect(count() == countBefore + 1) }
        #expect(frontBefore == frontBundleID())
    }

    private func frontBundleID() -> String { NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?" }

    /// The same inputs while the user is away (design 8.5.6): the popup the engine will not choose from behind the user's
    /// window is chosen with the fixture brought forward, and the user's front app (the holder) is back when the run ends.
    /// Takes the keyboard focus for a moment: VM only. Run after the background test, with the holder in front.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil && PickyDeviceControlLiveTests.environment["PICKY_LIVE_AWAY"] == "1"))
    func finishesThePopupInFrontWhileTheUserIsAwayThroughARealDaemon() async throws {
        let engine = ExternalDaemonEngine(socketPath: try #require(Self.socketPath))
        let fixture = "day.picky.devctl.fixture"
        let executor = PickyDeviceControlExecutor(
            engine: engine, approver: PickyDeviceControlExecutorTests.FakeApprover(), presenter: PickyDeviceControlExecutorTests.FakePresenter(),
            intervention: PickyDeviceControlExecutorTests.FakeIntervention(), isAccessibilityTrusted: { true }, isEngineAvailable: { true },
            presence: Self.presence(away: true)
        )
        let native = { (role: PickyDeviceControlRole, name: String) in
            PickyDeviceControlTarget.selector(.init(app: fixture, window: "AXPOC Native", role: role, name: name))
        }
        let system = PickyMacSystemPresence()
        var report: [String: Any] = [
            "systemPresence": ["hardwareIdle": system.hardwareIdleSeconds(), "screenHidden": system.screenIsHidden(), "displayAwakeHolders": system.displayAwakeHolders().map(\.processName)],
        ]
        let frontBefore = frontBundleID()
        let current = await executor.run(request([.init(op: .read, target: native(.combobox, "Plan"))]))
        let wanted = current.steps.first?.value == "Pro" ? "Free" : "Pro"
        // A press on a popup behind another app's window is refused every time (it would open the menu over the user's
        // window), unlike choosing its item, which type-select does from behind on some tries. The filled name field has
        // no placeholder left to be named by, so it is found by its role.
        let field = PickyDeviceControlTarget.selector(.init(app: fixture, window: "AXPOC Native", role: .textbox))
        let acting = await executor.run(request([
            .init(op: .set, target: native(.checkbox, "Agree"), checked: false),
            .init(op: .set, target: field, value: "김철수"),
            .init(op: .click, target: native(.combobox, "Plan")),
            .init(op: .key, app: fixture, window: "AXPOC Native", combo: "escape"),
            .init(op: .set, target: native(.combobox, "Plan"), value: wanted),
        ]))
        try await Task.sleep(for: .milliseconds(600))
        report["systemPresenceAfter"] = ["hardwareIdle": system.hardwareIdleSeconds(), "screenHidden": system.screenIsHidden(), "displayAwakeHolders": system.displayAwakeHolders().map(\.processName)]
        report["input"] = try acting.jsonValue().foundationObject
        report["wanted"] = wanted
        report["frontBefore"] = frontBefore
        report["frontAfter"] = frontBundleID()
        if let logPath = Self.environment["PICKY_LIVE_FIXTURE_LOG"], let log = try? String(contentsOfFile: logPath, encoding: .utf8) {
            report["fixtureFinalState"] = log.split(separator: "\n").last { $0.hasPrefix("native ") }.map(String.init) ?? ""
        }
        try writeReport(report, suffix: "-away")
        #expect(acting.status == .completed && acting.steps.count == 5)
        #expect(acting.steps[2].dispatched && acting.steps[2].detail?.contains("in front") == true)
        // Chosen from an open menu, the value is read back as a change (`changed`, VM 2026-12-19) or confirmed.
        #expect(acting.steps.last.map { [.confirmed, .changed].contains($0.effect) } == true)
        if let state = report["fixtureFinalState"] as? String { #expect(state.contains("plan=\(wanted)") && state.contains("name=김철수")) }
        #expect(report["frontAfter"] as? String == frontBefore)
    }

    /// Brings a running app forward through the engine and waits until it is: macOS may ignore the test host asking from
    /// behind. Only the live fixture and holder are ever passed.
    private func bringForward(_ bundleID: String, engine: ExternalDaemonEngine) async throws {
        let app = try #require(NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first)
        let pid = Int(app.processIdentifier)
        // The engine refuses a pid alone for an app with several windows, like the fixture.
        var args: [String: JSONValue] = ["pid": .number(Double(pid))]
        if let window = PickyDeviceControlSystem.frontWindowID(pid: pid) { args["window_id"] = .number(Double(window)) }
        _ = try await engine.call("bring_to_front", arguments: args, timeout: 5)
        for _ in 0..<40 where frontBundleID() != bundleID { try await Task.sleep(for: .milliseconds(100)) }
    }

    /// Operating the app the user already has in front (A1): the run is not refused or stopped for it, and
    /// nothing is "restored" because the target was already in front. The shell brings the fixture forward.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil && PickyDeviceControlLiveTests.fixtureInFront))
    func operatesTheFixtureWhileItIsTheFrontApp() async throws {
        let fixture = "day.picky.devctl.fixture"
        let engine = FrontRecordingEngine(ExternalDaemonEngine(socketPath: try #require(Self.socketPath)))
        let approver = PickyDeviceControlExecutorTests.FakeApprover()
        let front = LiveFrontRecorder(restores: true)
        let executor = PickyDeviceControlExecutor(
            engine: engine, approver: approver, presenter: PickyDeviceControlExecutorTests.FakePresenter(),
            intervention: PickyDeviceControlExecutorTests.FakeIntervention(),
            isAccessibilityTrusted: { true }, isEngineAvailable: { true },
            frontApplication: front.frontApplication, activateApplication: front.activate
        )
        let frontBefore = frontBundleID()
        #expect(frontBefore == fixture)
        let native = { (role: PickyDeviceControlRole, name: String) in
            PickyDeviceControlTarget.selector(.init(app: fixture, window: "AXPOC Native", role: role, name: name))
        }
        let result = await executor.run(request([
            .init(op: .set, target: native(.checkbox, "Agree"), checked: true),
            .init(op: .set, target: native(.textbox, "Name"), value: "앞 앱"),
            .init(op: .key, app: fixture, window: "AXPOC Native", combo: "tab"),
            .init(op: .click, target: native(.button, "Increment")),
        ]))
        var report: [String: Any] = ["run": try result.jsonValue().foundationObject]
        report["frontBefore"] = frontBefore
        report["frontAfter"] = frontBundleID()
        report["frontReads"] = front.reads
        report["restoreRequests"] = front.restoreRequests
        report["engineRestores"] = engine.bringToFront.map(\.app)
        report["approvalRequests"] = approver.requests.count
        if let logPath = Self.environment["PICKY_LIVE_FIXTURE_LOG"], let log = try? String(contentsOfFile: logPath, encoding: .utf8) {
            report["fixtureFinalState"] = log.split(separator: "\n").last { $0.hasPrefix("native ") }.map(String.init) ?? ""
        }
        try writeReport(report, suffix: "-front-operate")
        #expect(result.steps.allSatisfy { $0.next != .needsTakeover })
        #expect(result.steps.count == 4 && result.steps.prefix(2).allSatisfy { $0.effect == .confirmed })
        if let state = report["fixtureFinalState"] as? String {
            #expect(state.contains("agree=true") && state.contains("name=앞 앱") && state.contains("count=1"))
        }
        #expect(front.restoreRequests.isEmpty && engine.bringToFront.isEmpty)
        #expect(frontBundleID() == fixture)
    }

    /// The front-app restore against real apps (A2, design 8.5). The holder is in front; the fixture comes forward after
    /// a press on it; the executor must put the holder back through the engine. Then the same press with the fixture
    /// already in front restores nothing. The test host stands in for Picky in the background: the report also says
    /// whether macOS honored its own `NSRunningApplication.activate`, the way Picky used to restore.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil && PickyDeviceControlLiveTests.holderBundleID != nil))
    func putsTheHolderBackAfterTheFixtureComesForward() async throws {
        let fixture = "day.picky.devctl.fixture"
        let holder = try #require(Self.holderBundleID)
        let base = ExternalDaemonEngine(socketPath: try #require(Self.socketPath))
        let comeForward = PickyDeviceControlTarget.selector(.init(app: fixture, window: "AXPOC Native", role: .button, name: "Come forward"))
        var report: [String: Any] = [:]

        func run(_ recorder: LiveFrontRecorder, _ engine: FrontRecordingEngine) async -> PickyDeviceControlRunResult {
            let executor = PickyDeviceControlExecutor(
                engine: engine, approver: PickyDeviceControlExecutorTests.FakeApprover(), presenter: PickyDeviceControlExecutorTests.FakePresenter(),
                intervention: PickyDeviceControlExecutorTests.FakeIntervention(),
                isAccessibilityTrusted: { true }, isEngineAvailable: { true },
                frontApplication: recorder.frontApplication, activateApplication: recorder.activate
            )
            return await executor.run(request([.init(op: .click, target: comeForward)]))
        }

        // The test host asks macOS from behind, as Picky's restore did; the engine then makes sure the holder is in front.
        try await bringForward(fixture, engine: base)
        let fixtureFront = frontBundleID()
        if let app = NSRunningApplication.runningApplications(withBundleIdentifier: holder).first { _ = app.activate(options: []) }
        try await Task.sleep(for: .seconds(1))
        report["activateFromBehind"] = ["frontBefore": fixtureFront, "asked": holder, "frontAfter": frontBundleID()]
        try await bringForward(holder, engine: base)

        // Holder in front, fixture behind: the press pulls the fixture forward and Picky sends the holder back.
        let holderFrontBefore = frontBundleID()
        let pulled = LiveFrontRecorder(restores: true)
        let pulling = FrontRecordingEngine(base)
        pulling.pullsForwardOnClick = true
        let first = await run(pulled, pulling)
        try await Task.sleep(for: .milliseconds(800))
        report["pulled"] = [
            "frontBefore": holderFrontBefore, "engineRestores": pulling.bringToFront.map { ["app": $0.app, "frontThen": $0.frontThen] },
            "macOSRestores": pulled.restoreRequests, "frontReads": pulled.reads, "frontAfter": frontBundleID(),
            "run": try first.jsonValue().foundationObject,
        ] as [String: Any]

        // Fixture already in front: nothing to restore.
        try await bringForward(fixture, engine: base)
        let alreadyFront = LiveFrontRecorder(restores: true)
        let still = FrontRecordingEngine(base)
        let second = await run(alreadyFront, still)
        try await Task.sleep(for: .milliseconds(800))
        report["alreadyFront"] = [
            "frontBefore": fixture, "engineRestores": still.bringToFront.map(\.app), "macOSRestores": alreadyFront.restoreRequests,
            "frontReads": alreadyFront.reads, "frontAfter": frontBundleID(), "run": try second.jsonValue().foundationObject,
        ] as [String: Any]
        try writeReport(report, suffix: "-front-restore")

        #expect(holderFrontBefore == holder)
        #expect(first.steps.count == 1 && first.steps[0].next != .needsTakeover)
        #expect(pulling.bringToFront.map(\.app) == [holder] && pulling.bringToFront.map(\.frontThen) == [fixture])
        #expect(pulled.restoreRequests.isEmpty)
        #expect((report["pulled"] as? [String: Any])?["frontAfter"] as? String == holder)
        #expect(second.steps.count == 1 && second.steps[0].next != .needsTakeover)
        #expect(still.bringToFront.isEmpty && alreadyFront.restoreRequests.isEmpty)
        #expect((report["alreadyFront"] as? [String: Any])?["frontAfter"] as? String == fixture)
    }

    /// The 2026-12-16 Telegram attempt against the panel probe (tools/ax-control-poc/panel-probe-app.swift, sandboxed like
    /// Telegram): open the attach menu, pick File in that menu window without naming it, choose a file in the Open panel,
    /// then answer an alert. Needs `PICKY_LIVE_PANEL_FILE`, a file under one of the panel's sidebar places, and
    /// Accessibility for the test host (the panel walk is Picky's own). Run it in a VM: the probe shows windows.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil && PickyDeviceControlLiveTests.environment["PICKY_LIVE_PANEL_FILE"] != nil))
    func attachesAFileThroughAPopupMenuAndAnOpenPanelThroughARealDaemon() async throws {
        let engine = ExternalDaemonEngine(socketPath: try #require(Self.socketPath))
        let file = try #require(Self.environment["PICKY_LIVE_PANEL_FILE"])
        let app = "day.picky.devctl.panelprobe"
        let executor = PickyDeviceControlExecutor(
            engine: engine, approver: PickyDeviceControlExecutorTests.FakeApprover(), presenter: PickyDeviceControlExecutorTests.FakePresenter(),
            intervention: PickyDeviceControlExecutorTests.FakeIntervention(), isAccessibilityTrusted: { true }, isEngineAvailable: { true }
        )
        func target(_ role: PickyDeviceControlRole, _ name: String) -> PickyDeviceControlTarget { .selector(.init(app: app, role: role, name: name)) }
        var report: [String: Any] = [:]

        let opened = await executor.run(request([.init(op: .click, target: target(.button, "Attach"))]))
        report["openMenu"] = try opened.jsonValue().foundationObject
        #expect(opened.steps.first?.effect == .changed)
        #expect(opened.steps.first?.snapshot?.contains(" menu") == true)

        // The probe's window, by id (a title needs Screen Recording): "window <id> ..." heads the snapshot.
        let mainWindow = try #require(opened.steps.first?.snapshot?.split(whereSeparator: \.isWhitespace).dropFirst().first.map(String.init))

        let attached = await executor.run(request([
            .init(op: .click, target: target(.menuitem, "File")),
            // Named, so only the panel on the probe's window may be walked (its sheet).
            .init(op: .chooseFile, app: app, window: mainWindow, files: [file]),
            .init(op: .snapshot, app: app, query: "Attached"),
        ]))
        report["attach"] = try attached.jsonValue().foundationObject
        #expect(attached.status == .completed)
        #expect(attached.steps[1].effect == .confirmed, "\(attached.steps.map { $0.detail ?? "" })")
        #expect(attached.steps[2].snapshot?.contains("Attached: " + (file as NSString).lastPathComponent) == true)

        let alert = await executor.run(request([
            .init(op: .click, target: target(.button, "Show Alert")),
            .init(op: .click, target: target(.button, "OK")),
        ]))
        report["alert"] = try alert.jsonValue().foundationObject
        try writeReport(report, suffix: "-panel")
        #expect(alert.status == .completed)
        #expect(alert.steps[0].effect == .changed && alert.steps[0].detail?.contains("It opened") == true)
    }

    private func writeReport(_ report: [String: Any], suffix: String) throws {
        guard let path = Self.environment["PICKY_LIVE_RESULTS"] else { return }
        let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
        try data.write(to: URL(fileURLWithPath: path + suffix + ".json"))
    }
}

private extension JSONValue {
    var foundationObject: Any {
        switch self {
        case .string(let value): value
        case .number(let value): value
        case .bool(let value): value
        case .null: NSNull()
        case .array(let value): value.map(\.foundationObject)
        case .object(let value): value.mapValues(\.foundationObject)
        }
    }
}
