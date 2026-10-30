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

/// Leaves the Picky window signed out, so a live run never asks macOS for the keychain.
@MainActor
private final class NoCookies: PickyBrowserCookieImporting {
    func importCookies(for url: URL, intoBrowserPID pid: Int, sourceWindowTitle: String?) async -> PickyBrowserCookieImportOutcome { .nothingToImport }
}

/// Passes every call through and remembers which tools were called, and what each `browser_prepare` answered.
@MainActor
private final class RecordingEngine: PickyCuaDriverCalling {
    let inner: PickyCuaDriverCalling
    var tools: [String] = []
    var prepareResults: [String] = []
    init(_ inner: PickyCuaDriverCalling) { self.inner = inner }
    func call(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult {
        tools.append(tool)
        let result = try await inner.call(tool, arguments: arguments, timeout: timeout)
        if tool == "browser_prepare" { prepareResults.append(String(result.text.prefix(600))) }
        return result
    }
}

/// Records who is in front each time the executor looks, and every restore it asks for. With `restores` the
/// activation is real (what production does outside tests), so the test can read the front app afterwards.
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
            isAccessibilityTrusted: { true }, isEngineAvailable: { true }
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
        // The count label is not in the fixture's accessibility tree, so the final click changes state
        // the window cannot show: by the contract that grades as suspected_noop and ends the run, last.
        let acting = await executor.run(request([
            .init(op: .set, target: native(.checkbox, "Agree"), checked: true),
            .init(op: .set, target: native(.textbox, "Name"), value: "홍길동"),
            .init(op: .set, target: native(.combobox, "Plan"), value: "Pro"),
            .init(op: .menu, app: fixture, path: ["Fixture", "Do Thing"]),
            .init(op: .click, target: native(.button, "Increment")),
        ]))
        report["input"] = try acting.jsonValue().foundationObject
        report["approvalRequests"] = approver.requests.count
        report["mascotApproaches"] = presenter.approaches.count
        report["frontBefore"] = frontBefore ?? ""
        report["frontAfter"] = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
        try writeReport(report, suffix: "-executor")
        #expect(acting.steps.prefix(3).allSatisfy { $0.effect == .confirmed && $0.evidence == .verifiedChange })
        #expect(acting.steps.count == 5 && acting.steps[3].effect == .unverifiable)
        #expect(approver.requests.count == 1)
        if let logPath = Self.environment["PICKY_LIVE_FIXTURE_LOG"], let log = try? String(contentsOfFile: logPath, encoding: .utf8) {
            let state = log.split(separator: "\n").last { $0.hasPrefix("native ") }.map(String.init) ?? ""
            report["fixtureFinalState"] = state
            #expect(state.contains("agree=true") && state.contains("name=홍길동") && state.contains("plan=Pro") && state.contains("menu=1") && state.contains("count=1"))
            try writeReport(report, suffix: "-executor")
        }
        #expect(report["frontBefore"] as? String == report["frontAfter"] as? String)
    }

    /// The Picky browser route: `open url` launches an isolated throwaway Chromium profile, and the
    /// page fixture is operated through CDP. Once that window is open, Chromium targets mean it.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil && PickyDeviceControlLiveTests.environment["PICKY_LIVE_BROWSER_URL"] != nil))
    func operatesAPageInThePickyBrowserThroughARealDaemon() async throws {
        let engine = ExternalDaemonEngine(socketPath: try #require(Self.socketPath))
        let url = try #require(Self.environment["PICKY_LIVE_BROWSER_URL"])
        let approver = PickyDeviceControlExecutorTests.FakeApprover()
        let executor = PickyDeviceControlExecutor(
            engine: engine, approver: approver, presenter: PickyDeviceControlExecutorTests.FakePresenter(),
            intervention: PickyDeviceControlExecutorTests.FakeIntervention(),
            isAccessibilityTrusted: { true }, isEngineAvailable: { true }
        )
        let chrome = "com.google.Chrome"
        let page = { (role: PickyDeviceControlRole, name: String) in
            PickyDeviceControlTarget.selector(.init(app: chrome, role: role, name: name))
        }
        let result = await executor.run(request([
            .init(op: .open, url: url),
            .init(op: .waitFor, target: page(.button, "Increment"), timeoutMs: 8000),
            .init(op: .snapshot, app: chrome),
            .init(op: .set, target: page(.checkbox, "Agree"), checked: true),
            .init(op: .set, target: page(.combobox, "Plan"), value: "Pro"),
            .init(op: .type, target: page(.textbox, "Email"), text: "me@picky.day", replace: true),
            .init(op: .read, target: page(.checkbox, "Agree")),
            .init(op: .read, target: page(.combobox, "Plan")),
            .init(op: .read, target: page(.textbox, "Email")),
        ]))
        var report: [String: Any] = ["run": try result.jsonValue().foundationObject]
        report["approvalRequests"] = approver.requests.count
        try writeReport(report, suffix: "-browser")
        #expect(result.status == .completed)
        #expect(result.steps.suffix(3).map(\.value) == ["true", "Pro", "me@picky.day"])
        #expect(approver.requests.count == 1)
    }

    /// The user's own signed-in Chrome (design 8.5.2): the shell opens fixture.html in a new window of the user's Chrome
    /// and names it in `PICKY_LIVE_USER_CHROME_WINDOW`. The first run attaches after one approval and operates the page;
    /// a second run reads it again without asking or attaching again.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil && PickyDeviceControlLiveTests.environment["PICKY_LIVE_USER_CHROME_WINDOW"] != nil))
    func operatesAPageInTheUsersOwnChromeThroughARealDaemon() async throws {
        let engine = RecordingEngine(ExternalDaemonEngine(socketPath: try #require(Self.socketPath)))
        let windowTitle = try #require(Self.environment["PICKY_LIVE_USER_CHROME_WINDOW"])
        let approver = PickyDeviceControlExecutorTests.FakeApprover()
        let executor = PickyDeviceControlExecutor(
            engine: engine, approver: approver, presenter: PickyDeviceControlExecutorTests.FakePresenter(),
            intervention: PickyDeviceControlExecutorTests.FakeIntervention(),
            isAccessibilityTrusted: { true }, isEngineAvailable: { true }
        )
        let chrome = "com.google.Chrome"
        let page = { (role: PickyDeviceControlRole, name: String) in
            PickyDeviceControlTarget.selector(.init(app: chrome, window: windowTitle, role: role, name: name))
        }
        let frontBefore = frontBundleID()
        let first = await executor.run(request([
            .init(op: .snapshot, app: chrome, window: windowTitle),
            .init(op: .click, target: page(.button, "Increment")),
            .init(op: .set, target: page(.checkbox, "Agree"), checked: true),
            .init(op: .set, target: page(.combobox, "Plan"), value: "Pro"),
            .init(op: .type, target: page(.textbox, "Email"), text: "me@picky.day", replace: true),
            .init(op: .read, target: page(.checkbox, "Agree")),
            .init(op: .read, target: page(.combobox, "Plan")),
            .init(op: .read, target: page(.textbox, "Email")),
        ]))
        let firstTools = engine.tools
        let frontAfterFirst = frontBundleID()
        let second = await executor.run(request([.init(op: .snapshot, app: chrome, window: windowTitle)]))
        let secondTools = Array(engine.tools.dropFirst(firstTools.count))
        var report: [String: Any] = [
            "first": try first.jsonValue().foundationObject, "second": try second.jsonValue().foundationObject,
            "approvalRequests": approver.requests.count, "firstTools": firstTools, "secondTools": secondTools,
            "frontBefore": frontBefore, "frontAfterFirst": frontAfterFirst, "frontAfterSecond": frontBundleID(),
        ]
        report["prepareResults"] = engine.prepareResults
        try writeReport(report, suffix: "-user-chrome")
        #expect(first.status == .completed)
        #expect(first.steps.suffix(3).map(\.value) == ["true", "Pro", "me@picky.day"])
        #expect(second.status == .completed)
        #expect(second.steps.first?.snapshot?.contains("count=1") == true)
        #expect(approver.requests.count == 1)
        #expect(!secondTools.contains("browser_prepare"))
    }

    /// Page dialogs, uploads, and scrolling in Picky's own window (design 8.5.5), on tools/ax-control-poc's ops page
    /// served at `PICKY_LIVE_OPS_URL`: a confirm behind "Ask", a visible file input, a hidden one behind "Attach", and
    /// a list that loads more when scrolled. `PICKY_LIVE_UPLOAD_FILE` is the file to upload.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil && PickyDeviceControlLiveTests.environment["PICKY_LIVE_OPS_URL"] != nil))
    func answersDialogsUploadsAndScrollsInThePickyBrowserThroughARealDaemon() async throws {
        let engine = ExternalDaemonEngine(socketPath: try #require(Self.socketPath))
        let url = try #require(Self.environment["PICKY_LIVE_OPS_URL"])
        let file = try #require(Self.environment["PICKY_LIVE_UPLOAD_FILE"])
        let executor = PickyDeviceControlExecutor(
            engine: engine, approver: PickyDeviceControlExecutorTests.FakeApprover(), presenter: PickyDeviceControlExecutorTests.FakePresenter(),
            intervention: PickyDeviceControlExecutorTests.FakeIntervention(),
            isAccessibilityTrusted: { true }, isEngineAvailable: { true }, cookieImporter: NoCookies()
        )
        let chrome = "com.google.Chrome"
        let page = { (role: PickyDeviceControlRole, name: String) in PickyDeviceControlTarget.selector(.init(app: chrome, role: role, name: name)) }
        let long = { (steps: [PickyDeviceControlStep]) in
            PickyDeviceControlRequest(version: 1, caller: .init(surface: .cli, origin: .desktop, sessionId: "live-smoke", label: "Live smoke"), steps: steps, limits: .init(maxDurationMs: 120_000))
        }
        let opened = await executor.run(long([.init(op: .open, url: url)]))
        let clicked = await executor.run(long([.init(op: .click, target: page(.button, "Ask"))]))
        let blocked = await executor.run(long([.init(op: .snapshot, app: chrome)]))
        let answered = await executor.run(long([.init(op: .dialog, app: chrome, action: .accept)]))
        let visible = await executor.run(long([.init(op: .upload, target: page(.button, "Visible file"), files: [file])]))
        let hidden = await executor.run(long([.init(op: .upload, target: page(.button, "Attach"), files: [file])]))
        // As an agent would: the snapshot marks the list [scroll], and its ref names it.
        let listed = await executor.run(long([.init(op: .snapshot, app: chrome, max: 200)]))
        let listRef = listed.steps[0].snapshot?.split(separator: "\n").first { $0.hasSuffix("[scroll]") }?.split(separator: " ").first.map(String.init) ?? "w0:s00000000:0"
        let scrolled = await executor.run(long([.init(op: .scroll, target: .ref(listRef), direction: .down), .init(op: .snapshot, app: chrome, query: "Item 2", max: 200)]))
        let after = await executor.run(long([.init(op: .snapshot, app: chrome, query: ":")]))
        var report: [String: Any] = [:]
        for (key, run) in [("opened", opened), ("clicked", clicked), ("blocked", blocked), ("answered", answered), ("visible", visible), ("hidden", hidden), ("listed", listed), ("scrolled", scrolled), ("after", after)] {
            report[key] = try run.jsonValue().foundationObject
        }
        try writeReport(report, suffix: "-ops")
        #expect(clicked.steps[0].effect == .changed && clicked.steps[0].detail?.contains("dialog") == true)
        #expect(blocked.steps[0].next == .correctRequest)
        #expect(answered.steps[0].effect == .confirmed && answered.steps[0].snapshot?.contains("accepted") == true)
        #expect(visible.status == .completed && hidden.status == .completed)
        #expect(after.steps[0].snapshot?.contains("hidden:1") == true)
        #expect(scrolled.steps[0].effect == .changed && scrolled.steps[1].snapshot?.contains("Item 20") == true)

        // The cookie path's own transport, from inside the app: a test cookie set in the Picky window reads back.
        let profiles = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/CuaDriver/BrowserProfiles")
        let newest = try FileManager.default.contentsOfDirectory(at: profiles, includingPropertiesForKeys: [.contentModificationDateKey])
            .filter { $0.lastPathComponent.hasPrefix("isolated-") }
            .max { (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate ?? .distantPast) ?? .distantPast < (try? $1.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate ?? .distantPast) ?? .distantPast }
        let profile = try #require(newest)
        let activePort = try String(contentsOf: profile.appendingPathComponent("DevToolsActivePort"), encoding: .utf8)
        let endpoint = try #require(PickyChromeCookieImporter.devToolsEndpoint(activePortFile: activePort))
        let cookie = PickyChromiumCookie(hostKey: ".example.com", name: "picky_live", value: "v1", path: "/", expiresUTC: 0, isSecure: true, isHTTPOnly: true, sameSite: 1)
        try await PickyChromeCookieImporter.setCookies([PickyChromiumCookies.devToolsParameter(cookie)], at: endpoint)
        let connection = PickyDevToolsConnection(endpoint: endpoint)
        defer { connection.close() }
        let stored = try await connection.send("Storage.getCookies")["cookies"] as? [[String: Any]] ?? []
        #expect(stored.contains { $0["name"] as? String == "picky_live" && $0["domain"] as? String == ".example.com" && $0["httpOnly"] as? Bool == true })
    }

    private func frontBundleID() -> String { NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?" }

    /// Brings a running app forward and waits until it is. Only the live fixture and holder are ever passed.
    private func bringForward(_ bundleID: String) async throws {
        let app = try #require(NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first)
        _ = app.activate(options: [])
        for _ in 0..<40 where frontBundleID() != bundleID { try await Task.sleep(for: .milliseconds(100)) }
    }

    /// Operating the app the user already has in front (A1): the run is not refused or stopped for it, and
    /// nothing is "restored" because the target was already in front. The shell brings the fixture forward.
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil && PickyDeviceControlLiveTests.fixtureInFront))
    func operatesTheFixtureWhileItIsTheFrontApp() async throws {
        let fixture = "day.picky.devctl.fixture"
        let engine = ExternalDaemonEngine(socketPath: try #require(Self.socketPath))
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
        #expect(front.restoreRequests.isEmpty)
        #expect(frontBundleID() == fixture)
    }

    /// The front-app restore against real apps (A2). The holder is in front; pressing the fixture's
    /// "Come forward" makes the fixture activate itself; the executor must put the holder back. Then the same
    /// press with the fixture already in front restores nothing. Activation is real here (production gates it off in tests).
    @Test(.enabled(if: PickyDeviceControlLiveTests.socketPath != nil && PickyDeviceControlLiveTests.holderBundleID != nil))
    func putsTheHolderBackAfterTheFixtureComesForward() async throws {
        let fixture = "day.picky.devctl.fixture"
        let holder = try #require(Self.holderBundleID)
        let engine = ExternalDaemonEngine(socketPath: try #require(Self.socketPath))
        let comeForward = PickyDeviceControlTarget.selector(.init(app: fixture, window: "AXPOC Native", role: .button, name: "Come forward"))
        var report: [String: Any] = [:]

        func run(_ recorder: LiveFrontRecorder) async -> PickyDeviceControlRunResult {
            let executor = PickyDeviceControlExecutor(
                engine: engine, approver: PickyDeviceControlExecutorTests.FakeApprover(), presenter: PickyDeviceControlExecutorTests.FakePresenter(),
                intervention: PickyDeviceControlExecutorTests.FakeIntervention(),
                isAccessibilityTrusted: { true }, isEngineAvailable: { true },
                frontApplication: recorder.frontApplication, activateApplication: recorder.activate
            )
            return await executor.run(request([.init(op: .click, target: comeForward)]))
        }

        // Holder in front, fixture behind: the press pulls the fixture forward and Picky sends the holder back.
        try await bringForward(holder)
        let holderFrontBefore = frontBundleID()
        let pulled = LiveFrontRecorder(restores: true)
        let first = await run(pulled)
        try await Task.sleep(for: .milliseconds(800))
        report["pulled"] = [
            "frontBefore": holderFrontBefore, "frontAtRestore": pulled.frontAtRestore, "restoreRequests": pulled.restoreRequests,
            "frontReads": pulled.reads, "frontAfter": frontBundleID(), "run": try first.jsonValue().foundationObject,
        ] as [String: Any]

        // Fixture already in front: nothing to restore.
        try await bringForward(fixture)
        let alreadyFront = LiveFrontRecorder(restores: true)
        let second = await run(alreadyFront)
        try await Task.sleep(for: .milliseconds(800))
        report["alreadyFront"] = [
            "frontBefore": fixture, "restoreRequests": alreadyFront.restoreRequests, "frontReads": alreadyFront.reads,
            "frontAfter": frontBundleID(), "run": try second.jsonValue().foundationObject,
        ] as [String: Any]
        try writeReport(report, suffix: "-front-restore")

        #expect(holderFrontBefore == holder)
        #expect(first.steps.count == 1 && first.steps[0].next != .needsTakeover)
        #expect(pulled.frontAtRestore == [fixture])
        #expect(pulled.restoreRequests == [holder])
        #expect((report["pulled"] as? [String: Any])?["frontAfter"] as? String == holder)
        #expect(second.steps.count == 1 && second.steps[0].next != .needsTakeover)
        #expect(alreadyFront.restoreRequests.isEmpty)
        #expect((report["alreadyFront"] as? [String: Any])?["frontAfter"] as? String == fixture)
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
