//
//  PickyDeviceControlBrowserSessions.swift
//  Picky
//
//  The browser windows device control has bound and their lifecycle (docs/device-control-design.md 8.5.2 to 8.5.5):
//  Picky's own isolated window and its Chrome cookies, attaching to the user's signed-in window and waiting for
//  Chrome's own remote-debugging prompt, ending idle sessions, and a web page's JavaScript dialogs and file pickers.
//  The executor owns steps, approval, and the engine connection; it hands this type the few of them it needs.
//

import Foundation

@MainActor
final class PickyDeviceControlBrowserSessions {
    typealias Run = PickyDeviceControlRun
    typealias Session = PickyDeviceControlBrowserSession
    typealias StepStop = PickyDeviceControlStepStop

    struct Dependencies {
        /// An engine call bounded by the run, in the given engine session (nil: the run's own).
        var call: (_ tool: String, _ arguments: [String: JSONValue], _ run: Run, _ session: String?, _ timeout: TimeInterval?) async throws -> PickyCuaToolResult
        /// `end_session`, sent even after a cancel.
        var endEngineSession: (_ label: String, _ run: Run) async -> Void
        /// Drops what the executor read from a window whose session ended.
        var forgetWindow: (_ windowID: Int) -> Void
        var requireApproval: (_ run: Run, _ bundleID: String) async throws -> Void
        var interruption: (_ run: Run) -> StepStop?
        var displayName: (_ bundleID: String) -> String
        /// The user's own Chrome main window title, which names the profile to take cookies from.
        var sourceWindowTitle: () -> String?
        var cookieImporter: PickyBrowserCookieImporting
        var fileChooser: PickyBrowserFileChooserUploading
        var now: () -> TimeInterval
        var sleep: (Duration) async throws -> Void
    }

    struct Timing {
        var browserWindowTimeout: TimeInterval
        var browserPromptWait: TimeInterval
        var browserIdleLifetime: TimeInterval
        var userBrowserIdleLifetime: TimeInterval
    }

    private let dependencies: Dependencies
    private let timing: Timing
    /// Bound browser windows by native window id.
    private var sessions: [Int: Session] = [:]
    /// When each browser session label was last used, for the idle lifetimes.
    private var labelsLastUsed: [String: TimeInterval] = [:]
    /// The hosts whose Chrome cookies each Picky browser session already received.
    private var cookieHostsByLabel: [String: Set<String>] = [:]

    init(dependencies: Dependencies, timing: Timing) {
        self.dependencies = dependencies
        self.timing = timing
    }

    subscript(windowID: Int) -> Session? { sessions[windowID] }

    /// The pids of every Picky window, which are never the user's own browser.
    var pickyPIDs: Set<Int> { Set(sessions.values.filter { $0.kind == .picky }.map(\.pid)) }

    func pickyBrowser(_ run: Run) -> Session? {
        sessions.values.first { $0.kind == .picky && $0.label == run.browserSessionLabel }
    }

    /// An engine call went to this session label.
    func touch(_ label: String) { labelsLastUsed[label] = dependencies.now() }

    /// The engine process restarted: none of its sessions exist any more.
    func forgetAll() {
        sessions = [:]
        labelsLastUsed = [:]
        cookieHostsByLabel = [:]
    }

    private func call(_ tool: String, _ arguments: [String: JSONValue], _ run: Run, session: String? = nil, timeout: TimeInterval? = nil) async throws -> PickyCuaToolResult {
        try await dependencies.call(tool, arguments, run, session, timeout)
    }

    private func page(_ session: Session) -> [String: JSONValue] {
        ["target_id": .string(session.targetID), "tab_id": .string(session.tabID)]
    }

    // MARK: - Pages

    func readPage(_ session: Session, run: Run) async throws -> PickyCuaToolResult {
        var arguments = page(session)
        arguments["snapshot_format"] = .string("semantic_v2")
        return try await call("get_browser_state", arguments, run, session: session.label)
    }

    func navigate(_ session: Session, to url: String, run: Run) async throws -> PickyCuaToolResult {
        var arguments = page(session)
        arguments["url"] = .string(url)
        return try await call("browser_navigate", arguments, run, session: session.label)
    }

    /// Copies the user's Chrome cookies for the address's site into the Picky window before it goes there, once per
    /// site and window (design 8.5.3). Never stops the step: the window opens signed out when this cannot be done.
    /// The time counts like the approval card's, because macOS may be asking the user about the keychain.
    func bringSignIn(for url: String, into session: Session, run: Run) async -> String? {
        guard let address = URL(string: url), let host = address.host?.lowercased(), !host.isEmpty,
              cookieHostsByLabel[session.label]?.contains(host) != true else { return nil }
        let started = dependencies.now()
        let outcome = await dependencies.cookieImporter.importCookies(for: address, intoBrowserPID: session.pid, sourceWindowTitle: dependencies.sourceWindowTitle())
        run.deadline += max(0, dependencies.now() - started)
        if outcome.isSettled { cookieHostsByLabel[session.label, default: []].insert(host) }
        return outcome.note(host: host)
    }

    // MARK: - JavaScript dialogs (design 8.5.5)

    /// The page-owned alert, confirm, prompt, or leave-page dialog open in the tab, if any. While one is open the
    /// page is stopped and a page read waits a minute, so reads ask this first; it answers at once.
    func openDialog(in session: Session, run: Run) async throws -> (id: String, kind: String)? {
        var arguments = page(session)
        arguments["action"] = .string("inspect")
        let result = try await call("browser_dialog", arguments, run, session: session.label, timeout: 45)
        guard !result.isError, result.bool("present") == true, let id = result.string("dialog_id") else { return nil }
        return (id, result.string("kind") ?? "dialog")
    }

    func answerDialog(_ id: String, accept: Bool, text: String?, in session: Session, run: Run) async throws -> PickyCuaToolResult {
        var arguments = page(session)
        arguments["action"] = .string(accept ? "accept" : "dismiss")
        arguments["dialog_id"] = .string(id)
        if accept, let text { arguments["prompt_text"] = .string(text) }
        return try await call("browser_dialog", arguments, run, session: session.label)
    }

    /// What a step says when the page waits for an answer to its own dialog.
    static func dialogDetail(kind: String, bundleID: String) -> String {
        "The page shows a JavaScript \(kind) dialog and waits for an answer. Answer it first with {\"op\":\"dialog\",\"app\":\"\(bundleID)\",\"action\":\"accept\"} or \"dismiss\"."
    }

    // MARK: - File pickers

    /// Files for an element that opens a file picker rather than taking files itself (a hidden file input behind a
    /// button). Only in Picky's own window, whose DevTools endpoint Picky holds: the picker is intercepted, so no
    /// panel opens, and the files go to the input it was opened for.
    func uploadThroughFileChooser(_ files: [String], session: Session, pageURL: String?, run: Run, click: @escaping () async throws -> PickyCuaToolResult) async -> PickyBrowserFileChooserOutcome {
        guard session.kind == .picky else { return .unsupported }
        return await dependencies.fileChooser.upload(files, intoBrowserPID: session.pid, pageURL: pageURL, click: click)
    }

    // MARK: - Picky's own window

    /// The Picky window this caller opened, launching an isolated Chromium profile the first time. It stays open
    /// for later runs until it has been idle for `browserIdleLifetime`.
    func ensurePickyBrowser(_ run: Run) async throws -> Session {
        if let existing = pickyBrowser(run) { return existing }
        let label = run.browserSessionLabel
        do {
            return try await launchPickyBrowser(label: label, run: run)
        } catch {
            // A browser may exist even though binding failed or the run was cancelled: close it now.
            await endBrowserSession(label: label, run: run)
            throw error
        }
    }

    private func launchPickyBrowser(label: String, run: Run) async throws -> Session {
        // Cua never revives an ended session name on its own, so the session is started each time a browser is.
        _ = try await call("start_session", [:], run, session: label)
        let prepared = try await call("browser_prepare", [
            "allow_launch": .bool(true), "profile": .object(["mode": .string("isolated_new")]),
        ], run, session: label)
        guard !prepared.isError, let pid = prepared.int("prepared_pid") else {
            throw StepStop.refused(PickyDeviceControlGrading.next(forEngineCode: prepared.code) == .needsTakeover ? .needsTakeover : .engineUnavailable, prepared.isError ? prepared.message : "The engine did not start a browser.")
        }
        // The launched window can take a moment to exist, and the tab list a moment more: try each
        // of the process's windows until one binds to a page.
        let limit = min(dependencies.now() + timing.browserWindowTimeout, run.deadline)
        var windowID: Int?
        var target: String?
        var tab: String?
        var lastFailure = "The Picky browser did not open a window in time."
        while target == nil || tab == nil {
            let listed = try await call("list_windows", ["pid": .number(Double(pid))], run, session: label)
            let candidates = PickyCuaEngineParsing.windows(from: listed).filter { $0.pid == pid }.sorted { $0.zIndex > $1.zIndex }
            for window in candidates {
                let attempt = try await call("get_browser_state", ["pid": .number(Double(pid)), "window_id": .number(Double(window.windowID))], run, session: label)
                if attempt.isError { lastFailure = attempt.message; continue }
                let tabs = attempt.array("tabs") ?? []
                if let id = attempt.string("target_id"),
                   let tabID = (tabs.first(where: { $0["active"]?.boolValue == true }) ?? tabs.first)?["tab_id"]?.stringValue {
                    target = id
                    tab = tabID
                    windowID = window.windowID
                    break
                }
                lastFailure = String(attempt.text.prefix(200))
            }
            if target != nil, tab != nil { break }
            if dependencies.now() >= limit {
                throw StepStop.refused(.observeBeforeRetry, "The Picky browser window could not be bound: \(lastFailure)")
            }
            try await dependencies.sleep(.milliseconds(250))
        }
        guard let target, let tab, let windowID else {
            throw StepStop.refused(.observeBeforeRetry, "The Picky browser window could not be bound.")
        }
        let session = Session(kind: .picky, label: label, pid: pid, windowID: windowID, targetID: target, tabID: tab)
        sessions[windowID] = session
        return session
    }

    // MARK: - The user's own window

    /// Engine codes that mean the user's browser window is not attached yet.
    private static let attachCodes: Set<String> = ["browser_consent_required", "browser_requires_setup"]

    /// The user's own browser window, bound in this run so the read sees the tab in front now. The first time,
    /// the engine attaches to the signed-in profile: that turns on the browser's remote debugging and brings the
    /// browser in front for its own prompt, so the user is asked before (plan decision 11). Later runs share the
    /// engine's connection and do not ask again just to look.
    func userBrowserSession(for located: PickyDeviceControlLocatedWindow, run: Run) async throws -> Session {
        if run.boundUserWindows.contains(located.windowID), let bound = sessions[located.windowID], bound.kind == .user { return bound }
        let label = run.userBrowserLabel
        if !run.startedUserBrowserSession {
            _ = try await call("start_session", [:], run, session: label)
            run.startedUserBrowserSession = true
        }
        let window: [String: JSONValue] = ["pid": .number(Double(located.pid)), "window_id": .number(Double(located.windowID))]
        var bound = try await call("get_browser_state", window, run, session: label)
        if bound.isError, let code = bound.code, Self.attachCodes.contains(code) {
            try await dependencies.requireApproval(run, located.bundleID)
            if let stop = dependencies.interruption(run), stop.next != .observeBeforeRetry { throw stop }
            var prepare = window
            prepare["strategy"] = .object(["kind": .string("existing_profile")])
            prepare["delivery_mode"] = .string("foreground")
            let before = try await windowIDs(ofPID: located.pid, run: run)
            var prepared = try await call("browser_prepare", prepare, run, session: label)
            if prepared.isError {
                // Chrome asks "Allow remote debugging?" in a window of its own and the engine gives up after a few
                // seconds, long before a person answers. A window that appeared with the attempt is that question:
                // wait for it to close, then try once more. Trying again while it is open would stack another one.
                let prompts = try await windowIDs(ofPID: located.pid, run: run).subtracting(before)
                if !prompts.isEmpty {
                    try await waitForBrowserPrompts(prompts, pid: located.pid, bundleID: located.bundleID, run: run)
                    prepared = try await call("browser_prepare", prepare, run, session: label)
                }
            }
            if prepared.isError {
                throw StepStop.refused(
                    PickyDeviceControlGrading.next(forEngineCode: prepared.code),
                    "Picky could not attach to your \(dependencies.displayName(located.bundleID)) window: \(prepared.message)"
                )
            }
            bound = try await call("get_browser_state", window, run, session: label)
        }
        let tabs = bound.array("tabs") ?? []
        guard !bound.isError, let target = bound.string("target_id"),
              let tab = (tabs.first(where: { $0["active"]?.boolValue == true }) ?? tabs.first)?["tab_id"]?.stringValue else {
            throw StepStop.refused(.observeBeforeRetry, bound.isError ? bound.message : "The browser window has no page to read.")
        }
        let session = Session(kind: .user, label: label, pid: located.pid, windowID: located.windowID, targetID: target, tabID: tab)
        sessions[located.windowID] = session
        run.boundUserWindows.insert(located.windowID)
        return session
    }

    private func windowIDs(ofPID pid: Int, run: Run) async throws -> Set<Int> {
        let listed = try await call("list_windows", ["pid": .number(Double(pid))], run)
        return Set(PickyCuaEngineParsing.windows(from: listed).filter { $0.pid == pid }.map(\.windowID))
    }

    /// Waits for the user to answer the browser's own prompt. Like the approval card, the wait comes out of the
    /// run's allowance for the user's answers, not out of its work budget.
    private func waitForBrowserPrompts(_ prompts: Set<Int>, pid: Int, bundleID: String, run: Run) async throws {
        let started = dependencies.now()
        defer {
            let waited = max(0, dependencies.now() - started)
            run.approvalWaitRemaining = max(0, run.approvalWaitRemaining - waited)
            run.deadline += waited
        }
        let limit = started + min(timing.browserPromptWait, run.approvalWaitRemaining)
        while true {
            if let stop = dependencies.interruption(run), stop.next != .observeBeforeRetry { throw stop }
            if try await windowIDs(ofPID: pid, run: run).isDisjoint(with: prompts) { return }
            if dependencies.now() >= limit {
                throw StepStop.refused(.needsApproval, "\(dependencies.displayName(bundleID)) is asking whether to allow remote debugging. Ask the user to press Allow in that window, then run this again.")
            }
            try await dependencies.sleep(.milliseconds(500))
        }
    }

    // MARK: - Lifetime

    /// Ends the browser sessions no run has used for their idle lifetime; a Picky window closes with its session.
    func endIdleBrowserSessions(_ run: Run) async {
        let userLabels = Set(sessions.values.filter { $0.kind == .user }.map(\.label))
        let now = dependencies.now()
        for (label, used) in labelsLastUsed
        where used < now - (userLabels.contains(label) ? timing.userBrowserIdleLifetime : timing.browserIdleLifetime) {
            await endBrowserSession(label: label, run: run)
        }
    }

    func endBrowserSession(label: String, run: Run) async {
        await dependencies.endEngineSession(label, run)
        labelsLastUsed[label] = nil
        cookieHostsByLabel[label] = nil
        for (windowID, session) in sessions where session.label == label {
            sessions[windowID] = nil
            dependencies.forgetWindow(windowID)
            run.boundUserWindows.remove(windowID)
        }
        if label == run.userBrowserLabel { run.startedUserBrowserSession = false }
    }
}
