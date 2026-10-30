//
//  PickyDeviceControlExecutor.swift
//  Picky
//
//  Runs a device control IR request step by step (docs/device-control-design.md 8.5). It enforces
//  the safety rules in one place: blocked apps, one approval before the first input, snapshot
//  receipts, background delivery only, and stopping when the user takes the target back. The
//  engine is reached only through `PickyCuaDriverCalling`.
//

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import OSLog

@MainActor
final class PickyDeviceControlExecutor {
    struct Configuration {
        var pickyBundleID: String? = Bundle.main.bundleIdentifier
        var defaultTargetTimeoutMs = 5000
        var pollInterval: Duration = .milliseconds(300)
        var callTimeout: TimeInterval = 30
        var browserWindowTimeout: TimeInterval = 8
        /// How long `open` with a url waits for the page before it reports where the tab is.
        var pageLoadTimeout: TimeInterval = 10
        /// Cua holds a browser input for up to 40 s when the page opens a JavaScript dialog (measured 2026-10-30), so a
        /// browser call waits that long before it counts as lost.
        var browserInputTimeout: TimeInterval = 45
        /// A Picky browser session no run has used for this long is ended when the next run starts.
        var browserIdleLifetime: TimeInterval = 300
        /// The same for the user's own browser. Matches the engine's connection lifetime: a new connection makes
        /// Chrome ask the user again.
        var userBrowserIdleLifetime: TimeInterval = PickyCuaDriverProcess.userBrowserIdleTimeout
        /// How long to wait for the user to answer the browser's own remote-debugging prompt.
        var browserPromptWait: TimeInterval = 60
    }

    // Run state lives in PickyDeviceControlRunState.swift; the short names keep the step code readable.
    private typealias StepStop = PickyDeviceControlStepStop
    private typealias LocatedWindow = PickyDeviceControlLocatedWindow
    private typealias TrackedWindow = PickyDeviceControlTrackedWindow
    private typealias LastInput = PickyDeviceControlLastInput
    private typealias BrowserSession = PickyDeviceControlBrowserSession
    private typealias PendingFront = PickyDeviceControlPendingFront
    private typealias Run = PickyDeviceControlRun

    private let logger = PickyLog.logger(.agentClient)
    private let engine: PickyCuaDriverCalling
    private let approver: PickyDeviceControlApproving
    private let presenter: PickyDeviceControlPresenting
    private let intervention: PickyDeviceControlIntervening
    private let configuration: Configuration
    private let isAccessibilityTrusted: () -> Bool
    private let isEngineAvailable: () -> Bool
    private let isGuideActive: () -> Bool
    private let userSettings: PickyDeviceControlSettingsAccess
    private let grants: PickyDeviceControlTaskGrants
    private let mainAgentName: () -> String
    private let now: () -> TimeInterval
    private let frontApplication: () -> PickyDeviceControlFrontRestorePolicy.App?
    private let mainWindowTitle: (Int) -> String?
    private let runningPIDs: (String) -> [Int]
    private let cookieImporter: PickyBrowserCookieImporting
    private let fileChooser: PickyBrowserFileChooserUploading
    private let activateApplication: (PickyDeviceControlFrontRestorePolicy.App) -> Void
    private let sleep: (Duration) async throws -> Void

    private var receipts = PickyDeviceControlReceiptStore()
    private var windows: [Int: TrackedWindow] = [:]
    private var knownApps: [PickyCuaAppInfo] = []
    private var readWindowIDs: Set<Int> = []
    /// Bound browser windows and their lifecycle.
    private lazy var browserSessions = PickyDeviceControlBrowserSessions(
        dependencies: .init(
            call: { [unowned self] tool, arguments, run, session, timeout in try await self.call(tool, arguments, run: run, session: session, timeout: timeout) },
            endEngineSession: { [unowned self] label, run in
                // Not through `call`: this must still go out after a cancel. It is bounded by the run's own budget like any call.
                _ = try? await self.engine.call("end_session", arguments: ["session": .string(label)], timeout: self.boundedTimeout(10, run: run))
            },
            forgetWindow: { [unowned self] windowID in
                self.receipts.forget(windowID: windowID)
                self.windows[windowID] = nil
                self.readWindowIDs.remove(windowID)
            },
            requireApproval: { [unowned self] run, bundleID in try await self.requireApproval(run, extraBundleID: bundleID) },
            interruption: { [unowned self] run in self.interruptionStop(run) },
            displayName: { [unowned self] bundleID in self.displayName(forBundleID: bundleID) },
            sourceWindowTitle: { [unowned self] in self.userChromeWindowTitle() },
            cookieImporter: cookieImporter, fileChooser: fileChooser, now: now, sleep: sleep
        ),
        timing: .init(
            browserWindowTimeout: configuration.browserWindowTimeout, browserPromptWait: configuration.browserPromptWait,
            browserIdleLifetime: configuration.browserIdleLifetime, userBrowserIdleLifetime: configuration.userBrowserIdleLifetime
        )
    )
    private var activeRun: Run?
    private var cancelRequested = false
    /// Ends the engine call in flight, if any, so a cancel does not wait for it.
    private var abortInFlightCall: (() -> Void)?
    /// The mascot's approach in flight, if any; a cancel ends it at once instead of waiting out the flight.
    private var approachTask: Task<Void, Never>?
    /// The engine process the receipts, windows, and browser session above belong to.
    private var knownEngineGeneration: Int?

    var isBusy: Bool { activeRun != nil }

    init(
        engine: PickyCuaDriverCalling,
        approver: PickyDeviceControlApproving,
        presenter: PickyDeviceControlPresenting,
        intervention: PickyDeviceControlIntervening,
        configuration: Configuration = Configuration(),
        isAccessibilityTrusted: @escaping () -> Bool = { AXIsProcessTrusted() },
        isEngineAvailable: @escaping () -> Bool = { PickyCuaDriverLocator.locate() != nil },
        isGuideActive: @escaping () -> Bool = { false },
        userSettings: PickyDeviceControlSettingsAccess = .standard,
        grants: PickyDeviceControlTaskGrants? = nil,
        mainAgentName: @escaping () -> String = { PickyMainAgentNamePolicy.defaultName },
        now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        frontApplication: @escaping () -> PickyDeviceControlFrontRestorePolicy.App? = PickyDeviceControlSystem.frontApplication,
        mainWindowTitle: @escaping (Int) -> String? = PickyDeviceControlSystem.mainWindowTitle,
        runningPIDs: @escaping (String) -> [Int] = PickyDeviceControlSystem.runningPIDs,
        cookieImporter: PickyBrowserCookieImporting? = nil,
        fileChooser: PickyBrowserFileChooserUploading? = nil,
        activateApplication: @escaping (PickyDeviceControlFrontRestorePolicy.App) -> Void = PickyDeviceControlSystem.activate,
        sleep: @escaping (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.engine = engine
        self.approver = approver
        self.presenter = presenter
        self.intervention = intervention
        self.configuration = configuration
        self.isAccessibilityTrusted = isAccessibilityTrusted
        self.isEngineAvailable = isEngineAvailable
        self.isGuideActive = isGuideActive
        self.userSettings = userSettings
        self.grants = grants ?? PickyDeviceControlTaskGrants()
        self.mainAgentName = mainAgentName
        self.now = now
        self.frontApplication = frontApplication
        self.mainWindowTitle = mainWindowTitle
        self.runningPIDs = runningPIDs
        self.cookieImporter = cookieImporter ?? PickyChromeCookieImporter()
        self.fileChooser = fileChooser ?? PickyBrowserFileChooserUploader()
        self.activateApplication = activateApplication
        self.sleep = sleep
    }

    /// Stops the active run: the engine call in flight is abandoned (an input already sent may still land,
    /// and its step then reports `partial`), a waiting approval is withdrawn, and no further step starts.
    /// Does nothing when no run is active.
    func cancel() {
        guard activeRun != nil else { return }
        cancelRequested = true
        approver.cancelPending()
        abortInFlightCall?()
        approachTask?.cancel()
    }

    // MARK: - Run

    func run(_ request: PickyDeviceControlRequest) async -> PickyDeviceControlRunResult {
        let settings = userSettings.read()
        guard settings.isEnabled else {
            return .refused(next: .turnedOff, detail: "Device control is turned off in Picky settings.")
        }
        guard activeRun == nil else {
            return .refused(next: .windowBusy, detail: "Another device control run is active. Try again when it ends.")
        }
        guard isAccessibilityTrusted() else {
            return .refused(next: .needsPermission, detail: "Picky needs Accessibility access to operate other apps.")
        }
        guard isEngineAvailable() else {
            return .refused(next: .engineUnavailable, detail: "The device control engine is not installed with this build.")
        }
        if isGuideActive(), request.steps.contains(where: { $0.op.isInput }) {
            return .refused(next: .windowBusy, detail: "Picky is guiding you on screen right now.")
        }
        if let refusal = preflightRefusal(request, settings: settings) { return refusal }

        let run = Run(request: request, started: now(), settings: settings)
        activeRun = run
        cancelRequested = false
        intervention.begin()
        presenter.runStarted(appName: nil, totalSteps: request.steps.count)
        defer {
            intervention.end()
            presenter.runEnded()
            activeRun = nil
        }

        do {
            _ = try await call("start_session", ["session": .string(run.nativeSession)], run: run)
            knownApps = (try? await call("list_apps", [:], run: run)).map(PickyCuaEngineParsing.apps(from:)) ?? []
        } catch {
            if error is CancellationError { return .refused(next: .cancelled, detail: "The run was cancelled.") }
            return .refused(next: .engineUnavailable, detail: describe(error))
        }
        await browserSessions.endIdleBrowserSessions(run)

        var results: [PickyDeviceControlStepResult] = []
        var status = PickyDeviceControlRunResult.Status.completed
        for (index, step) in request.steps.enumerated() {
            restoreFrontIfNeeded(run)
            if let stop = interruptionStop(run) {
                results.append(finish(stop, index: index, step: step, elapsed: 0))
                status = .stopped
                break
            }
            presenter.stepStarted(number: index + 1, total: request.steps.count, appName: appName(for: step))
            let started = now()
            run.stepApprovalWait = 0
            run.stepApproach = 0
            var stepSucceeded = false
            do {
                var result = try await execute(step, index: index, run: run)
                result.elapsedMs = elapsedMs(since: started)
                if run.engineRestarted {
                    // A re-read that failed quietly can hide the restart; the run still ends here.
                    result.detail = [result.detail, describe(PickyCuaDriverError.engineRestarted)].compactMap { $0 }.joined(separator: " ")
                    if result.dispatched { result.effect = .partial; result.retrySafe = false }
                    result.next = .observeBeforeRetry
                    status = .stopped
                }
                results.append(result)
                logStep(result, started: started, run: run)
                if !result.allowsContinuing { status = .stopped }
                stepSucceeded = result.allowsContinuing && status != .stopped
            } catch let stop as StepStop {
                if stop.targetMissing, step.optional == true {
                    presenter.stepEnded(succeeded: false)
                    let skipped = PickyDeviceControlStepResult(
                        index: index, op: step.op.rawValue, dispatched: false, effect: .unverifiable, evidence: nil,
                        retrySafe: true, next: PickyDeviceControlNext.none, elapsedMs: elapsedMs(since: started),
                        detail: "Skipped: the optional target was not found."
                    )
                    results.append(skipped)
                    logStep(skipped, started: started, run: run)
                    continue
                }
                results.append(finish(stop, index: index, step: step, elapsed: elapsedMs(since: started)))
                logStep(results[results.count - 1], started: started, run: run)
                status = .stopped
            } catch {
                let stop = engineFailure(error, step: step)
                results.append(finish(stop, index: index, step: step, elapsed: elapsedMs(since: started)))
                logStep(results[results.count - 1], started: started, run: run)
                status = .stopped
            }
            restoreFrontIfNeeded(run)
            presenter.stepEnded(succeeded: stepSucceeded)
            if status == .stopped { break }
        }
        restoreFrontIfNeeded(run)
        await attachLastInputState(to: &results, run: run)
        return PickyDeviceControlRunResult(
            status: status,
            steps: results,
            snapshotRefs: run.snapshotRefs.isEmpty ? nil : run.snapshotRefs
        )
    }

    /// One notice line per step: where the time went. The log is the only place a slow step can be told apart
    /// from a slow approval or a long mascot flight; it changes nothing the run does.
    private func logStep(_ result: PickyDeviceControlStepResult, started: TimeInterval, run: Run) {
        let total = elapsedMs(since: started)
        let approvalMs = Int(run.stepApprovalWait * 1000)
        let approachMs = Int(run.stepApproach * 1000)
        logger.notice("device control step index=\(result.index, privacy: .public) op=\(result.op, privacy: .public) effect=\(result.effect.rawValue, privacy: .public) totalMs=\(total, privacy: .public) approvalWaitMs=\(approvalMs, privacy: .public) approachMs=\(approachMs, privacy: .public)")
    }

    /// A run that ends on an input step shows the window as that step left it, so the caller does not need a
    /// snapshot of its own to see the result. The grading re-read is reused; only a step with no re-read reads once.
    private func attachLastInputState(to results: inout [PickyDeviceControlStepResult], run: Run) async {
        guard let last = results.indices.last, results[last].snapshot == nil, results[last].dispatched,
              let input = run.lastInput, input.index == results[last].index, !run.engineRestarted else { return }
        var state = input.after
        if state == nil, input.located.route == .accessibility, interruptionStop(run) == nil {
            state = try? await readWindow(input.located, run: run, settle: false)
        }
        if let state { results[last].snapshot = render(state, query: nil, max: nil) }
    }

    // MARK: - Preflight and gating

    private func preflightRefusal(_ request: PickyDeviceControlRequest, settings: PickyDeviceControlUserSettings) -> PickyDeviceControlRunResult? {
        for (index, step) in request.steps.enumerated() {
            for bundleID in declaredBundleIDs(step) {
                if PickyDeviceControlSafetyPolicy.isBlocked(bundleID: bundleID, pickyBundleID: configuration.pickyBundleID) {
                    return refusedAt(index, step, .blockedTarget, "Picky does not operate \(bundleID): terminals, password managers, system settings, and Picky itself are off limits.")
                }
                if settings.blockedBundleIDs.contains(bundleID) {
                    return refusedAt(index, step, .blockedTarget, Self.userBlockedDetail(bundleID))
                }
            }
            // An address opens in the Picky browser, which is a Chromium browser the user may have blocked.
            if step.op == .open, step.url != nil, step.app == nil,
               let blocked = PickyDeviceControlSafetyPolicy.browserBundleIDs.sorted().first(where: settings.blockedBundleIDs.contains) {
                return refusedAt(index, step, .blockedTarget, "You blocked \(blocked) in Picky settings, and Picky opens addresses in a Chromium browser, so it does not open this address.")
            }
            if step.op == .key {
                guard let combo = step.combo.flatMap(PickyDeviceControlSafetyPolicy.parseCombo) else {
                    return refusedAt(index, step, .correctRequest, "The key combo is not valid. Use names like enter, cmd+s, or shift+tab.")
                }
                if let reason = PickyDeviceControlSafetyPolicy.refusalReason(forCombo: combo) {
                    return refusedAt(index, step, .blockedTarget, reason)
                }
            }
            if step.op == .open, let url = step.url, !Self.isOpenableURL(url) {
                return refusedAt(index, step, .correctRequest, "Only http and https addresses can be opened.")
            }
        }
        return nil
    }

    private func refusedAt(_ index: Int, _ step: PickyDeviceControlStep, _ next: PickyDeviceControlNext, _ detail: String) -> PickyDeviceControlRunResult {
        var result = PickyDeviceControlRunResult.refused(op: step.op.rawValue, next: next, detail: detail)
        result.steps[0].index = index
        return result
    }

    private static func isOpenableURL(_ text: String) -> Bool {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased() else { return false }
        return (scheme == "http" || scheme == "https") && url.host?.isEmpty == false
    }

    private func declaredBundleIDs(_ step: PickyDeviceControlStep) -> [String] {
        var ids: [String] = []
        if let app = step.app { ids.append(app) }
        if case .selector(let selector)? = step.target { ids.append(selector.app) }
        return ids
    }

    private func interruptionStop(_ run: Run) -> StepStop? {
        if cancelRequested || Task.isCancelled {
            return StepStop(effect: .partial, evidence: nil, retrySafe: false, next: .cancelled, detail: "The run was cancelled.")
        }
        if let interruption = intervention.interruption {
            return StepStop(effect: .partial, evidence: nil, retrySafe: false, next: .userTookOver, detail: interruption.detail)
        }
        if run.engineRestarted {
            return StepStop(effect: .refused, evidence: .requestRefused, retrySafe: true, next: .observeBeforeRetry, detail: describe(PickyCuaDriverError.engineRestarted))
        }
        if now() >= run.deadline {
            return StepStop(effect: .refused, evidence: .requestRefused, retrySafe: true, next: .observeBeforeRetry, detail: "The run reached its time limit.")
        }
        return nil
    }

    /// The first input step asks once for the whole run. Looking never asks.
    private func requireApproval(_ run: Run, extraBundleID: String? = nil) async throws {
        guard !run.approved else { return }
        // A session caller (the main agent or a Pickle) can be covered by a standing or per-task answer.
        // A caller outside Picky is asked every time.
        let caller = run.request.caller
        if let sessionID = caller.sessionId {
            if run.settings.alwaysAllow || grants.isGranted(sessionID: sessionID, turn: caller.turn) {
                run.approved = true
                return
            }
        }
        var bundleIDs: [String] = []
        for step in run.request.steps where step.op.needsApproval && step.op != .upload {
            bundleIDs.append(contentsOf: declaredBundleIDs(step))
            if case .ref(let ref)? = step.target, let bundle = bundleID(ofRef: ref) { bundleIDs.append(bundle) }
        }
        if let extraBundleID { bundleIDs.append(extraBundleID) }
        var seen = Set<String>()
        let names = bundleIDs.filter { seen.insert($0).inserted }.map(displayName(forBundleID:))
        switch await askUser(run, kind: .operate, appNames: names) {
        case .allowed(let decision):
            run.approved = true
            guard let sessionID = caller.sessionId else { break }
            if decision == .allowTask, let turn = caller.turn { grants.grant(sessionID: sessionID, turn: turn) }
            if decision == .allowAlways { userSettings.setAlwaysAllow(true) }
        case .declined: throw approvalStop(run, "The user did not allow this run.")
        case .outOfTime: throw approvalStop(run, Self.approvalOutOfTimeDetail)
        }
    }

    private static let approvalOutOfTimeDetail = "This run ran out of time to ask you."

    /// A no to a question. A cancel that withdrew the question is a cancel, not a refusal.
    private func approvalStop(_ run: Run, _ detail: String) -> StepStop {
        if cancelRequested { return interruptionStop(run) ?? StepStop.refused(.needsApproval, detail) }
        return StepStop.refused(.needsApproval, detail)
    }

    private enum AskOutcome { case allowed(PickyDeviceControlApprovalDecision), declined, outOfTime }

    /// One question to the user. All asks of a run share one waiting allowance, so a run cannot keep
    /// the daemon's approval wait open by asking again and again; once it is spent the answer is no,
    /// and the run says that it ran out of time rather than that the user declined.
    private func askUser(_ run: Run, kind: PickyDeviceControlApprovalRequest.Kind, appNames: [String]) async -> AskOutcome {
        guard run.approvalWaitRemaining > 0 else { return .outOfTime }
        let asked = now()
        let decision = await approver.requestApproval(PickyDeviceControlApprovalRequest(
            kind: kind,
            callerLabel: PickyDeviceControlCallerName.display(for: run.request.caller, mainAgentName: mainAgentName()),
            appNames: appNames,
            isSessionCaller: run.request.caller.sessionId != nil,
            isRemote: run.request.caller.origin == .remote,
            timeout: run.approvalWaitRemaining
        ))
        let waited = max(0, now() - asked)
        run.stepApprovalWait += waited
        run.approvalWaitRemaining = max(0, run.approvalWaitRemaining - waited)
        // Waiting for the user is not the run's work budget.
        run.deadline += waited
        if decision.isAllow { return .allowed(decision) }
        return run.approvalWaitRemaining <= 0 ? .outOfTime : .declined
    }

    private func bundleID(ofRef ref: String) -> String? {
        guard let parsed = PickyDeviceControlReceiptStore.parse(ref) else { return nil }
        return windows[parsed.windowID]?.located.bundleID
    }

    private func displayName(forBundleID bundleID: String) -> String {
        knownApps.first(where: { $0.bundleID == bundleID })?.name ?? bundleID.split(separator: ".").last.map(String.init) ?? bundleID
    }

    private func appName(for step: PickyDeviceControlStep) -> String? {
        if let app = declaredBundleIDs(step).first { return displayName(forBundleID: app) }
        if case .ref(let ref)? = step.target, let bundle = bundleID(ofRef: ref) { return displayName(forBundleID: bundle) }
        return nil
    }

    // MARK: - Engine calls

    private func call(_ tool: String, _ arguments: [String: JSONValue], run: Run, session: String? = nil, timeout: TimeInterval? = nil) async throws -> PickyCuaToolResult {
        var args = arguments
        args["session"] = .string(session ?? run.nativeSession)
        if run.engineRestarted { throw PickyCuaDriverError.engineRestarted }
        if let session, session != run.nativeSession { browserSessions.touch(session) }
        let limit = boundedTimeout(timeout ?? (tool.hasPrefix("browser_") ? configuration.browserInputTimeout : configuration.callTimeout), run: run)
        let engine = self.engine
        let result: PickyCuaToolResult
        do {
            result = try await abandonableCall { try await engine.call(tool, arguments: args, timeout: limit) }
        } catch {
            if error is CancellationError { throw error }
            try verifyEngineGeneration(run)
            throw error
        }
        try verifyEngineGeneration(run)
        return result
    }

    /// No engine call may outlive the run: its timeout never passes what is left of the run's budget
    /// (at least a second, so a call made right at the deadline can still answer).
    private func boundedTimeout(_ requested: TimeInterval, run: Run) -> TimeInterval {
        max(1, min(requested, run.deadline - now()))
    }

    /// Waits for `work`, or ends the wait at once when `cancel()` is called. The engine call itself cannot
    /// be recalled, so it finishes in the background and its answer is dropped.
    private func abandonableCall(_ work: @escaping () async throws -> PickyCuaToolResult) async throws -> PickyCuaToolResult {
        if cancelRequested { throw CancellationError() }
        return try await withCheckedThrowingContinuation { continuation in
            var settled = false
            let settle: (Result<PickyCuaToolResult, Error>) -> Void = { [weak self] outcome in
                guard !settled else { return }
                settled = true
                self?.abortInFlightCall = nil
                continuation.resume(with: outcome)
            }
            abortInFlightCall = { settle(.failure(CancellationError())) }
            Task { @MainActor in
                do { settle(.success(try await work())) } catch { settle(.failure(error)) }
            }
        }
    }

    /// A restarted engine process has none of the old one's sessions, windows, or snapshots, so what
    /// this executor learned from the old one is dropped, and a run that was using it stops.
    private func verifyEngineGeneration(_ run: Run) throws {
        let current = engine.engineGeneration
        guard let expected = run.engineGeneration else {
            // The run's first answer: this call may be the one that started the engine.
            run.engineGeneration = current
            if let known = knownEngineGeneration, known != current { forgetEngineState(run) }
            knownEngineGeneration = current
            return
        }
        guard current != expected else { return }
        run.engineRestarted = true
        knownEngineGeneration = current
        forgetEngineState(run)
        throw PickyCuaDriverError.engineRestarted
    }

    private func forgetEngineState(_ run: Run) {
        receipts = PickyDeviceControlReceiptStore()
        windows = [:]
        readWindowIDs = []
        knownApps = []
        browserSessions.forgetAll()
        run.boundUserWindows = []
        run.startedUserBrowserSession = false
        intervention.watch(pids: [], frames: [])
    }

    private func describe(_ error: Error) -> String {
        (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
    }

    /// An engine transport failure. Before dispatch nothing happened; after it the effect is unknown.
    private func engineFailure(_ error: Error, step: PickyDeviceControlStep, dispatched: Bool = false) -> StepStop {
        if error is CancellationError {
            return StepStop(effect: .partial, evidence: nil, retrySafe: false, next: .cancelled, detail: "The run was cancelled.", dispatched: dispatched || step.op.isInput)
        }
        if case PickyCuaDriverError.engineUnavailable = error {
            return StepStop.refused(.engineUnavailable, describe(error))
        }
        if dispatched || step.op.isInput {
            return StepStop(effect: .partial, evidence: nil, retrySafe: false, next: .observeBeforeRetry, detail: describe(error), dispatched: dispatched)
        }
        return StepStop.refused(.observeBeforeRetry, describe(error))
    }

    private func finish(_ stop: StepStop, index: Int, step: PickyDeviceControlStep, elapsed: Int) -> PickyDeviceControlStepResult {
        PickyDeviceControlStepResult(
            index: index, op: step.op.rawValue, dispatched: stop.dispatched, effect: stop.effect, evidence: stop.evidence,
            retrySafe: stop.retrySafe, next: stop.next, elapsedMs: elapsed, detail: stop.detail, snapshot: stop.snapshot
        )
    }

    private func elapsedMs(since start: TimeInterval) -> Int { max(0, Int((now() - start) * 1000)) }

    // MARK: - Dispatch

    private func execute(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        switch step.op {
        case .snapshot: return try await executeSnapshot(step, index: index, run: run)
        case .read: return try await executeRead(step, index: index, run: run)
        case .waitFor: return try await executeWaitFor(step, index: index, run: run)
        case .expect: return try await executeExpect(step, index: index, run: run)
        case .click, .set, .type: return try await executeElementInput(step, index: index, run: run)
        case .key: return try await executeKey(step, index: index, run: run)
        case .menu: return try await executeMenu(step, index: index, run: run)
        case .open: return try await executeOpen(step, index: index, run: run)
        case .confirm: return try await executeConfirm(step, index: index, run: run)
        case .dialog: return try await executeDialog(step, index: index, run: run)
        case .upload: return try await executeUpload(step, index: index, run: run)
        case .scroll: return try await executeScroll(step, index: index, run: run)
        case .hover: return try await executeHover(step, index: index, run: run)
        }
    }

    private func base(_ step: PickyDeviceControlStep, _ index: Int) -> PickyDeviceControlStepResult {
        PickyDeviceControlStepResult(
            index: index, op: step.op.rawValue, dispatched: false, effect: .observed, evidence: nil,
            retrySafe: true, next: PickyDeviceControlNext.none, elapsedMs: 0
        )
    }

    // MARK: - Observation

    private func executeSnapshot(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let app = step.app else { throw StepStop.refused(.correctRequest, "snapshot needs an app.") }
        let located = try await locate(app: app, window: step.window, run: run)
        let tracked = try await readWindow(located, run: run, settle: true)
        var result = base(step, index)
        result.snapshot = render(tracked, query: step.query, max: step.max)
        if let first = tracked.elements.first(where: { $0.role == .window }) ?? tracked.elements.first {
            run.snapshotRefs.append(PickyDeviceControlSnapshotRenderer.ref(windowID: located.windowID, snapshotID: tracked.snapshotID, row: first.row))
        }
        return result
    }

    private func executeRead(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let target = step.target else { throw StepStop.refused(.correctRequest, "read needs a target.") }
        let (_, element) = try await resolve(target, timeoutMs: nil, run: run, includesText: true)
        var result = base(step, index)
        result.evidence = .verifiedChange
        result.value = element.readableValue ?? ""
        return result
    }

    private func executeExpect(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let target = step.target else { throw StepStop.refused(.correctRequest, "expect needs a target.") }
        let (tracked, element) = try await resolve(target, timeoutMs: 1500, run: run, includesText: true)
        if let value = step.value, element.readableValue != value {
            throw StepStop.refused(.observeBeforeRetry, "Expected value \"\(value)\" but found \"\(element.readableValue ?? "")\".", snapshot: render(tracked, query: nil, max: nil))
        }
        if let checked = step.checked, element.isChecked != checked {
            throw StepStop.refused(.observeBeforeRetry, "Expected checked=\(checked) but found checked=\(element.isChecked.map { "\($0)" } ?? "none").", snapshot: render(tracked, query: nil, max: nil))
        }
        var result = base(step, index)
        result.evidence = .verifiedChange
        return result
    }

    private func executeWaitFor(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let target = step.target else { throw StepStop.refused(.correctRequest, "wait_for needs a target.") }
        let timeout = TimeInterval(step.timeoutMs ?? configuration.defaultTargetTimeoutMs) / 1000
        let limit = min(now() + timeout, run.deadline)
        var last: TrackedWindow?
        while true {
            if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
            let outcome: Lookup
            do {
                outcome = try await lookup(target, run: run, includesText: true)
            } catch let stop as StepStop where step.gone == true && (stop.next == .observeBeforeRetry || stop.next == .appUnavailable) {
                // The window or app went away: that is what "gone" waits for.
                var result = base(step, index)
                result.evidence = .verifiedChange
                result.detail = "The target is gone."
                return result
            }
            switch outcome {
            case .found(let tracked, let element):
                last = tracked
                if step.gone != true, step.value == nil || element.readableValue == step.value {
                    var result = base(step, index)
                    result.evidence = .verifiedChange
                    return result
                }
            case .missing(let tracked):
                last = tracked ?? last
                if step.gone == true {
                    var result = base(step, index)
                    result.evidence = .verifiedChange
                    return result
                }
            case .ambiguous(let tracked, let candidates):
                throw StepStop.refused(.correctRequest, "More than one element matches. Add name, id, or index:\n" + PickyDeviceControlSelectorResolver.describeCandidates(candidates), snapshot: render(tracked, query: nil, max: nil))
            case .indexOutOfRange(let tracked, let matches):
                throw StepStop.refused(.correctRequest, "index is larger than the \(matches) matching elements.", snapshot: render(tracked, query: nil, max: nil))
            }
            if now() >= limit {
                throw StepStop.refused(.observeBeforeRetry, step.gone == true ? "The target was still there when the wait ended." : "The target did not appear in time.", snapshot: last.map { render($0, query: nil, max: nil) })
            }
            try await sleep(configuration.pollInterval)
        }
    }

    // MARK: - Element lookup

    private enum Lookup {
        case found(TrackedWindow, PickyDeviceControlElement)
        case missing(TrackedWindow?)
        case ambiguous(TrackedWindow, [PickyDeviceControlElement])
        case indexOutOfRange(TrackedWindow, matches: Int)
    }

    /// `includesText` lets observation steps match unnumbered text rows; input steps never do.
    private func lookup(_ target: PickyDeviceControlTarget, run: Run, includesText: Bool = false) async throws -> Lookup {
        switch target {
        case .ref(let ref):
            guard let parsed = PickyDeviceControlReceiptStore.parse(ref), let known = windows[parsed.windowID] else {
                throw StepStop.refused(.correctRequest, "This ref was not printed by a snapshot here. Take a snapshot and use the refs it shows.")
            }
            let fresh = try await readWindow(known.located, run: run, settle: false)
            switch receipts.resolve(ref, latest: fresh.elements) {
            case .valid(let element, let bundleID):
                try checkNotBlocked(bundleID, run: run)
                return .found(fresh, element)
            case .stale(let reason):
                throw StepStop.refused(.observeBeforeRetry, reason, snapshot: render(fresh, query: nil, max: nil))
            case .unknown:
                throw StepStop.refused(.correctRequest, "This ref is not one a snapshot printed. Take a snapshot and use the refs it shows.")
            }
        case .selector(let selector):
            try checkNotBlocked(selector.app, run: run)
            let located = try await locate(app: selector.app, window: selector.window, run: run)
            let tracked = try await readWindow(located, run: run, settle: false)
            switch PickyDeviceControlSelectorResolver.resolve(selector, in: tracked.elements) {
            case .match(let element): return .found(tracked, element)
            case .none:
                guard includesText, !tracked.textRows.isEmpty else { return .missing(tracked) }
                switch PickyDeviceControlSelectorResolver.resolve(selector, in: tracked.textRows) {
                case .match(let element): return .found(tracked, element)
                case .none: return .missing(tracked)
                case .ambiguous(let candidates): return .ambiguous(tracked, candidates)
                case .indexOutOfRange(let matches): return .indexOutOfRange(tracked, matches: matches)
                }
            case .ambiguous(let candidates): return .ambiguous(tracked, candidates)
            case .indexOutOfRange(let matches): return .indexOutOfRange(tracked, matches: matches)
            }
        }
    }

    /// Finds exactly one element, waiting for it to appear until the timeout.
    private func resolve(
        _ target: PickyDeviceControlTarget, timeoutMs: Int?, run: Run, includesText: Bool = false
    ) async throws -> (TrackedWindow, PickyDeviceControlElement) {
        let timeout = TimeInterval(timeoutMs ?? configuration.defaultTargetTimeoutMs) / 1000
        let limit = min(now() + timeout, run.deadline)
        while true {
            switch try await lookup(target, run: run, includesText: includesText) {
            case .found(let tracked, let element):
                return (tracked, element)
            case .ambiguous(let tracked, let candidates):
                throw StepStop.refused(.correctRequest, "More than one element matches. Add name, id, or index:\n" + PickyDeviceControlSelectorResolver.describeCandidates(candidates), snapshot: render(tracked, query: nil, max: nil))
            case .indexOutOfRange(let tracked, let matches):
                throw StepStop.refused(.correctRequest, "index is larger than the \(matches) matching elements.", snapshot: render(tracked, query: nil, max: nil))
            case .missing(let tracked):
                if now() >= limit {
                    var stop = StepStop.refused(.observeBeforeRetry, "No element matches.", snapshot: tracked.map { render($0, query: nil, max: nil) })
                    stop.targetMissing = true
                    throw stop
                }
                if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
                try await sleep(configuration.pollInterval)
            }
        }
    }

    private func checkNotBlocked(_ bundleID: String, run: Run) throws {
        if PickyDeviceControlSafetyPolicy.isBlocked(bundleID: bundleID, pickyBundleID: configuration.pickyBundleID) {
            throw StepStop.refused(.blockedTarget, "Picky does not operate \(bundleID).")
        }
        if run.settings.blockedBundleIDs.contains(bundleID) {
            throw StepStop.refused(.blockedTarget, Self.userBlockedDetail(bundleID))
        }
    }

    private static func userBlockedDetail(_ bundleID: String) -> String {
        "You blocked \(bundleID) in Picky settings, so Picky does not operate it."
    }

    private func render(_ tracked: TrackedWindow, query: String?, max: Int?) -> String {
        PickyDeviceControlSnapshotRenderer.render(
            windowID: tracked.located.windowID, snapshotID: tracked.snapshotID, title: tracked.located.title,
            elements: tracked.elements, query: query, max: max, truncated: tracked.truncated, textRows: tracked.textRows, url: tracked.url
        )
    }

    // MARK: - Windows

    /// `windowID` names one exact window of the app (the engine's own answer), skipping the title filter.
    private func locate(app bundleID: String, window filter: String?, run: Run, windowID exactID: Int? = nil) async throws -> LocatedWindow {
        try checkNotBlocked(bundleID, run: run)
        if PickyDeviceControlSafetyPolicy.route(forBundleID: bundleID) == .browser {
            // The Picky window this caller opened comes first, unless `window` names another one.
            if let picky = browserSessions.pickyBrowser(run) {
                let title = windows[picky.windowID]?.located.title ?? ""
                if filter == nil || PickyDeviceControlWindowPicker.matches(filter, windowID: picky.windowID, title: title) {
                    return LocatedWindow(pid: picky.pid, windowID: picky.windowID, title: title, bundleID: bundleID, route: .browser, frame: nil)
                }
            }
            return try await locateUserBrowser(bundleID, window: filter, run: run)
        }
        let candidates = try await windowCandidates(bundleID, excludingPIDs: [], run: run)
        if let exactID {
            guard let window = candidates.first(where: { $0.windowID == exactID }) else {
                throw StepStop.refused(.observeBeforeRetry, "Window \(exactID) of \(displayName(forBundleID: bundleID)) is gone.")
            }
            return LocatedWindow(pid: window.pid, windowID: window.windowID, title: window.title, bundleID: bundleID, route: .accessibility, frame: window.bounds)
        }
        let window = try pickWindow(candidates, matching: filter, bundleID: bundleID)
        return LocatedWindow(pid: window.pid, windowID: window.windowID, title: window.title, bundleID: bundleID, route: .accessibility, frame: window.bounds)
    }

    /// A window of the user's own browser, never a Picky window, bound to the tab it shows.
    private func locateUserBrowser(_ bundleID: String, window filter: String?, run: Run) async throws -> LocatedWindow {
        let pickyPIDs = Set(browserSessions.pickyPIDs)
        let window = try pickWindow(try await windowCandidates(bundleID, excludingPIDs: pickyPIDs, run: run), matching: filter, bundleID: bundleID)
        let located = LocatedWindow(pid: window.pid, windowID: window.windowID, title: window.title, bundleID: bundleID, route: .browser, frame: window.bounds, isUserBrowser: true)
        _ = try await browserSessions.userBrowserSession(for: located, run: run)
        return located
    }

    /// Every window of the app's running processes, leaving out the given ones (Picky's own browser windows).
    /// Every window of the app's running processes, leaving out the given ones (Picky's own browser windows). The
    /// processes are the engine's and macOS's together: the engine may list one process of a bundle only.
    private func windowCandidates(_ bundleID: String, excludingPIDs excluded: Set<Int>, run: Run) async throws -> [PickyCuaWindowInfo] {
        func pids() -> [Int] {
            let engine = knownApps.filter { $0.bundleID == bundleID && $0.isRunning }.map(\.pid)
            var seen = Set<Int>()
            return (engine + runningPIDs(bundleID)).filter { !excluded.contains($0) && seen.insert($0).inserted }
        }
        var processes = pids()
        if processes.isEmpty {
            knownApps = (try? await call("list_apps", [:], run: run)).map(PickyCuaEngineParsing.apps(from:)) ?? knownApps
            processes = pids()
        }
        guard !processes.isEmpty else {
            throw StepStop.refused(.appUnavailable, "\(displayName(forBundleID: bundleID)) is not running. Use open with app to launch it.")
        }
        var candidates: [PickyCuaWindowInfo] = []
        for pid in processes {
            let listed = try await call("list_windows", ["pid": .number(Double(pid))], run: run)
            candidates.append(contentsOf: PickyCuaEngineParsing.windows(from: listed).filter { $0.pid == pid })
        }
        return candidates
    }

    private func pickWindow(_ candidates: [PickyCuaWindowInfo], matching filter: String?, bundleID: String) throws -> PickyCuaWindowInfo {
        var mains: [Int: String] = [:]
        if filter == nil { for pid in Set(candidates.map(\.pid)) { mains[pid] = mainWindowTitle(pid) } }
        switch PickyDeviceControlWindowPicker.pick(from: candidates, matching: filter, mainWindowTitles: mains, frontPID: frontApplication()?.pid) {
        case .one(let window):
            return window
        case .none:
            throw StepStop.refused(.observeBeforeRetry, filter == nil ? "\(displayName(forBundleID: bundleID)) has no open window." : "No window of \(displayName(forBundleID: bundleID)) matches \"\(filter ?? "")\".")
        case .ambiguous(let matches):
            let list = matches.map { "\($0.windowID) \"\($0.title)\"" }.joined(separator: ", ")
            throw StepStop.refused(.correctRequest, "More than one window matches. Use a longer title or a window id: \(list)")
        }
    }

    private func readWindow(_ located: LocatedWindow, run: Run, settle: Bool) async throws -> TrackedWindow {
        var tracked = try await readOnce(located, run: run)
        // A window's first read can miss web content that arrives a moment later (plan 2.6, finding 1).
        if located.route == .accessibility, (settle || tracked.elements.count < 3), !readWindowIDs.contains(located.windowID) {
            try? await sleep(.milliseconds(250))
            if let second = try? await readOnce(located, run: run), second.elements.count >= tracked.elements.count { tracked = second }
        }
        readWindowIDs.insert(located.windowID)
        windows[located.windowID] = tracked
        receipts.issue(windowID: located.windowID, snapshotID: tracked.snapshotID, bundleID: located.bundleID, elements: tracked.elements)
        watchTargets()
        return tracked
    }

    private func readOnce(_ located: LocatedWindow, run: Run) async throws -> TrackedWindow {
        switch located.route {
        case .accessibility:
            let result = try await call("get_window_state", [
                "pid": .number(Double(located.pid)), "window_id": .number(Double(located.windowID)),
                "include_screenshot": .bool(false), "tree_format": .string("both"), "max_elements": .number(500),
            ], run: run)
            if result.isError {
                let code = result.code ?? ""
                if code == "window_id_not_found" { receipts.forget(windowID: located.windowID); windows[located.windowID] = nil }
                throw StepStop.refused(.observeBeforeRetry, code == "window_id_not_found" ? "The window is gone." : result.message)
            }
            guard var state = PickyCuaEngineParsing.windowState(from: result) else {
                throw StepStop.refused(.observeBeforeRetry, "The engine returned a window state this build cannot read: \(String(result.text.prefix(160)))")
            }
            if state.degradedReason == "screen_locked" {
                throw StepStop.refused(.observeBeforeRetry, "The screen is locked.")
            }
            if state.elements.isEmpty, state.degradedReason != nil {
                // The app may still be starting (`ax_app_launching`); one retry.
                try? await sleep(.milliseconds(400))
                if let retry = try? await call("get_window_state", [
                    "pid": .number(Double(located.pid)), "window_id": .number(Double(located.windowID)),
                    "include_screenshot": .bool(false), "tree_format": .string("both"), "max_elements": .number(500),
                ], run: run), let again = PickyCuaEngineParsing.windowState(from: retry) { state = again }
            }
            var located = located
            if let title = state.title { located.title = title }
            return TrackedWindow(
                located: located, snapshotID: state.snapshotID, elements: state.elements, truncated: state.truncated,
                contentSignature: state.contentSignature, textRows: state.textRows, browserSnapshotNumber: nil
            )
        case .browser:
            let session: BrowserSession
            if located.isUserBrowser {
                session = try await browserSessions.userBrowserSession(for: located, run: run)
            } else {
                guard let picky = browserSessions[located.windowID] else {
                    throw StepStop.refused(.observeBeforeRetry, "The Picky browser window is gone. Use open with a url to open it again.")
                }
                session = picky
            }
            // An open page dialog stops the page, and a read would wait a minute for it.
            if let dialog = try await browserSessions.openDialog(in: session, run: run) {
                throw StepStop.refused(.correctRequest, PickyDeviceControlBrowserSessions.dialogDetail(kind: dialog.kind, bundleID: located.bundleID))
            }
            var result = try await browserSessions.readPage(session, run: run)
            if result.isError, located.isUserBrowser {
                // The engine can keep a tab target that no longer exists (measured 2026-10-30 after a page opened a new
                // tab: "No target with given id found", on every later run). A fresh session binds the window anew;
                // the browser connection outlives the session, so this does not make the browser ask again.
                await browserSessions.endBrowserSession(label: session.label, run: run)
                result = try await browserSessions.readPage(try await browserSessions.userBrowserSession(for: located, run: run), run: run)
            }
            guard !result.isError, let state = PickyCuaEngineParsing.browserState(from: result) else {
                if result.isError, located.isUserBrowser { run.boundUserWindows.remove(located.windowID) }
                throw StepStop.refused(.observeBeforeRetry, result.isError ? result.message : "The engine returned a page state this build cannot read.")
            }
            var located = located
            located.title = state.title ?? ""
            return TrackedWindow(
                located: located, snapshotID: PickyCuaEngineParsing.browserSnapshotID(number: state.snapshotNumber),
                elements: state.elements, truncated: !state.complete, browserSnapshotNumber: state.snapshotNumber, url: state.url
            )
        }
    }

    private func watchTargets() {
        let tracked = Array(windows.values)
        intervention.watch(
            pids: Set(tracked.map(\.located.pid)),
            frames: tracked.compactMap { $0.located.route == .accessibility ? ($0.elements.first(where: { $0.role == .window })?.frame ?? $0.located.frame) : nil }
        )
    }

    // MARK: - Front app

    /// Remembers the user's front app right before an accessibility input is sent, so Picky's own step does not
    /// leave the target in front for good. Overwrites any earlier record: nothing pending carries over a step.
    private func recordFront(_ run: Run, op: PickyDeviceControlOp, located: LocatedWindow) {
        run.pendingFront = nil
        guard located.route == .accessibility else { return }
        let targetPIDs: Set<Int> = [located.pid]
        guard let app = PickyDeviceControlFrontRestorePolicy.appToRecord(front: frontApplication(), targetPIDs: targetPIDs, op: op) else { return }
        run.pendingFront = PendingFront(app: app, targetPIDs: targetPIDs, op: op, inputCount: intervention.hardwareInputCount)
    }

    /// Puts the recorded app back when the target came forward since the dispatch and the user made no hardware
    /// input meanwhile. Checked after each step, before the next one, and at run end, so a late activation is caught.
    /// A restore is not a user action and stops nothing.
    private func restoreFrontIfNeeded(_ run: Run) {
        guard let pending = run.pendingFront else { return }
        let userInputSeen = intervention.hardwareInputCount != pending.inputCount
        if let app = PickyDeviceControlFrontRestorePolicy.appToRestore(
            recorded: pending.app, current: frontApplication(), targetPIDs: pending.targetPIDs, userInputSeen: userInputSeen, op: pending.op
        ) {
            run.pendingFront = nil
            activateApplication(app)
        } else if userInputSeen {
            run.pendingFront = nil
        }
    }

    // MARK: - Input

    /// The mascot goes to the element (or, for `key` and `menu`, to the window) and presses it; the caller
    /// dispatches right after. Only windows reached through accessibility: a browser page's frames are page
    /// coordinates, so the mascot stays where it is. A cancel or the user taking over during the flight ends
    /// the step before anything is sent.
    private func approachMascot(element: CGRect?, window tracked: TrackedWindow, run: Run) async throws {
        guard tracked.located.route == .accessibility else { return }
        let target = PickyDeviceControlMascotTarget(
            element: element,
            window: tracked.elements.first(where: { $0.role == .window })?.frame ?? tracked.located.frame,
            windowID: tracked.located.windowID
        )
        let flightStarted = now()
        let task = Task { @MainActor [presenter] in await presenter.approach(target) }
        approachTask = task
        await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
        approachTask = nil
        run.stepApproach += max(0, now() - flightStarted)
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
    }

    private func executeElementInput(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let target = step.target else { throw StepStop.refused(.correctRequest, "\(step.op.rawValue) needs a target.") }
        let (tracked, element) = try await resolve(target, timeoutMs: step.timeoutMs, run: run)
        guard element.isEnabled else {
            throw StepStop.refused(.correctRequest, "The element is disabled.", snapshot: render(tracked, query: nil, max: nil))
        }

        // Checkbox already in the wanted state: nothing to send.
        if step.op == .set, let wanted = step.checked, step.value == nil {
            guard let current = element.isChecked else {
                throw StepStop.refused(.correctRequest, "set checked needs a checkbox or switch.", snapshot: render(tracked, query: nil, max: nil))
            }
            if current == wanted {
                var result = base(step, index)
                result.effect = .confirmed
                result.evidence = .verifiedChange
                result.detail = "Already \(wanted ? "checked" : "unchecked")."
                return result
            }
        }

        try await requireApproval(run)
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        try await approachMascot(element: element.frame, window: tracked, run: run)

        recordFront(run, op: step.op, located: tracked.located)
        let outcome = try await dispatching(step, windowID: tracked.located.windowID) { try await perform(step, tracked: tracked, element: element, run: run) }
        return try await finishInput(step, index: index, tracked: tracked, element: element, outcome: outcome, run: run)
    }

    private struct ActionOutcome {
        var result: PickyCuaToolResult?
        var note: String?
        /// A value or state a re-read must show for the step to count as confirmed.
        var expectValue: String?
        var expectChecked: Bool?
        var skippedSend = false
    }

    /// Runs the engine calls that send an input. A transport failure inside them leaves the effect unknown.
    /// The window's refs end with it, as after any input: the send may have landed.
    private func dispatching<T>(_ step: PickyDeviceControlStep, windowID: Int, _ work: () async throws -> T) async throws -> T {
        do {
            return try await work()
        } catch let stop as StepStop {
            throw stop
        } catch {
            if step.op.isInput { receipts.invalidate(windowID: windowID) }
            throw engineFailure(error, step: step, dispatched: true)
        }
    }

    private func token(_ tracked: TrackedWindow, _ element: PickyDeviceControlElement) -> JSONValue {
        .string("\(tracked.snapshotID):\(element.row)")
    }

    private func axArgs(_ tracked: TrackedWindow, _ element: PickyDeviceControlElement) -> [String: JSONValue] {
        [
            "pid": .number(Double(tracked.located.pid)), "window_id": .number(Double(tracked.located.windowID)),
            "element_token": token(tracked, element),
        ]
    }

    private func browserArgs(_ tracked: TrackedWindow, _ element: PickyDeviceControlElement) throws -> [String: JSONValue] {
        guard let session = browserSessions[tracked.located.windowID], let number = tracked.browserSnapshotNumber else {
            throw StepStop.refused(.observeBeforeRetry, "The browser window is no longer attached. Take a new snapshot.")
        }
        return ["target_id": .string(session.targetID), "tab_id": .string(session.tabID), "ref": .string("p\(number):\(element.row)")]
    }

    private func perform(_ step: PickyDeviceControlStep, tracked: TrackedWindow, element: PickyDeviceControlElement, run: Run) async throws -> ActionOutcome {
        let isBrowser = tracked.located.route == .browser
        let browserSession = browserSessions[tracked.located.windowID]?.label
        switch step.op {
        case .click:
            if isBrowser {
                return ActionOutcome(result: try await call("browser_click", try browserArgs(tracked, element), run: run, session: browserSession))
            }
            var args = axArgs(tracked, element)
            if let action = step.action, action != .press { args["action"] = .string(action.rawValue) }
            return ActionOutcome(result: try await call("click", args, run: run))

        case .set where step.checked != nil && step.value == nil:
            let wanted = step.checked ?? false
            if isBrowser {
                return ActionOutcome(result: try await call("browser_click", try browserArgs(tracked, element), run: run, session: browserSession), expectChecked: wanted)
            }
            return ActionOutcome(result: try await call("click", axArgs(tracked, element), run: run), expectChecked: wanted)

        case .set:
            let value = step.value ?? ""
            if isBrowser {
                var args = try browserArgs(tracked, element)
                if element.role == .combobox {
                    args["label"] = .string(value)
                    var result = try await call("browser_select", args, run: run, session: browserSession)
                    if result.isError {
                        args["label"] = nil
                        args["value"] = .string(value)
                        result = try await call("browser_select", args, run: run, session: browserSession)
                    }
                    return ActionOutcome(result: result, expectValue: value)
                }
                args["text"] = .string(value)
                args["replace"] = .bool(true)
                return ActionOutcome(result: try await call("browser_type", args, run: run, session: browserSession), expectValue: value)
            }
            var args = axArgs(tracked, element)
            args["value"] = .string(value)
            var result = try await call("set_value", args, run: run)
            var note: String?
            if result.isError, element.role == .textbox {
                // Web text fields in WKWebView refuse AXValue writes; typing reaches them (plan 2.6).
                var typing = axArgs(tracked, element)
                typing["text"] = .string(value)
                result = try await call("type_text", typing, run: run)
                note = "The field does not accept a value write, so the text was typed; existing text may remain."
            }
            return ActionOutcome(result: result, note: note, expectValue: value)

        case .type:
            let text = step.text ?? ""
            if isBrowser {
                var args = try browserArgs(tracked, element)
                args["text"] = .string(text)
                if step.replace == true { args["replace"] = .bool(true) }
                return ActionOutcome(result: try await call("browser_type", args, run: run, session: browserSession), expectValue: step.replace == true ? text : nil)
            }
            if step.replace == true {
                var args = axArgs(tracked, element)
                args["value"] = .string(text)
                return ActionOutcome(result: try await call("set_value", args, run: run), expectValue: text)
            }
            var args = axArgs(tracked, element)
            args["text"] = .string(text)
            return ActionOutcome(result: try await call("type_text", args, run: run))

        default:
            throw StepStop.refused(.correctRequest, "\(step.op.rawValue) is not an element operation.")
        }
    }

    /// Re-reads the window after an input, compares, and grades. Every ref of the window ends here.
    private func finishInput(
        _ step: PickyDeviceControlStep, index: Int, tracked: TrackedWindow, element: PickyDeviceControlElement,
        outcome: ActionOutcome, run: Run
    ) async throws -> PickyDeviceControlStepResult {
        var result = base(step, index)
        if let engineResult = outcome.result, engineResult.isError, tracked.located.route == .browser,
           let session = browserSessions[tracked.located.windowID], let dialog = try? await browserSessions.openDialog(in: session, run: run) {
            // The engine reports a click that opened a page dialog as refused, after waiting for the stopped page.
            receipts.invalidate(windowID: tracked.located.windowID)
            result.dispatched = true
            result.effect = .changed
            result.evidence = .verifiedChange
            result.retrySafe = false
            result.detail = "The step went through. " + PickyDeviceControlBrowserSessions.dialogDetail(kind: dialog.kind, bundleID: tracked.located.bundleID)
            return result
        }
        if let engineResult = outcome.result, engineResult.isError {
            let next = PickyDeviceControlGrading.next(forEngineCode: engineResult.code)
            let stale = engineResult.code == "stale_element_token"
            result.effect = .refused
            result.evidence = .requestRefused
            result.retrySafe = true
            result.next = stale ? .observeBeforeRetry : next
            result.detail = engineResult.message
            if step.op == .click, PickyDeviceControlGrading.isUnsupportedAction(code: engineResult.code, message: engineResult.message) {
                result.next = .correctRequest
                result.detail = PickyDeviceControlGrading.unsupportedActionDetail(action: step.action ?? .press)
            }
            result.snapshot = render(tracked, query: nil, max: nil)
            return result
        }
        result.dispatched = true

        receipts.invalidate(windowID: tracked.located.windowID)
        func compare(_ after: TrackedWindow) -> PickyDeviceControlGrading.Diff {
            PickyDeviceControlGrading.diff(
                before: tracked.elements, after: after.elements, truncated: tracked.truncated || after.truncated,
                contentBefore: tracked.contentSignature, contentAfter: after.contentSignature
            )
        }
        // A user browser window binds again for each re-read, so a page that opened or switched to another tab is
        // read on the tab now in front, not on the one the input went to.
        let windowID = tracked.located.windowID
        let tabBefore = browserSessions[windowID]?.tabID
        func reread() async -> TrackedWindow? {
            if tracked.located.isUserBrowser { run.boundUserWindows.remove(windowID) }
            return try? await readWindow(tracked.located, run: run, settle: false)
        }
        func tabChanged() -> Bool { tracked.located.isUserBrowser && tabBefore != nil && browserSessions[windowID]?.tabID != tabBefore }
        var after = await reread()
        var diff: PickyDeviceControlGrading.Diff = after.map(compare) ?? .unavailable
        if diff == .unchanged {
            // Apps can apply an action a moment after it is delivered; read once more before calling it a no-op.
            try? await sleep(.milliseconds(350))
            if let again = await reread() {
                after = again
                diff = compare(again)
            }
        }
        var note = outcome.note
        if tabChanged() {
            diff = .changed
            note = [note, "Another tab is in front of this window now (the page opened or switched to it); later steps act on it."].compactMap { $0 }.joined(separator: " ")
        }

        run.lastInput = LastInput(index: index, located: tracked.located, after: after)

        var verified = false
        if let after, let counterpart = counterpart(of: element, in: after.elements) {
            if let value = outcome.expectValue { verified = counterpart.readableValue == value || counterpart.value == value }
            if let checked = outcome.expectChecked { verified = counterpart.isChecked == checked }
        }
        let grade = PickyDeviceControlGrading.grade(
            op: step.op, replace: step.replace ?? (step.op == .set ? true : nil),
            engine: verified ? .confirmed : PickyEngineEffect(rawValue: outcome.result?.effect), diff: diff
        )
        result.effect = grade.effect
        result.evidence = grade.evidence
        result.retrySafe = grade.retrySafe
        result.next = grade.next
        result.detail = [note, PickyDeviceControlGrading.detail(for: grade.effect, op: step.op)].compactMap { $0 }.joined(separator: " ")
        if result.detail?.isEmpty == true { result.detail = nil }
        if !result.allowsContinuing, let after { result.snapshot = render(after, query: nil, max: nil) }
        return result
    }

    /// The same control after a re-read: same row when the layout held, else the unique same-role, same-name element.
    private func counterpart(of element: PickyDeviceControlElement, in elements: [PickyDeviceControlElement]) -> PickyDeviceControlElement? {
        if let sameRow = elements.first(where: { $0.row == element.row && $0.role == element.role && $0.matchName == element.matchName }) { return sameRow }
        let same = elements.filter { $0.role == element.role && $0.matchName == element.matchName && element.matchName != nil }
        return same.count == 1 ? same[0] : nil
    }

    private func executeKey(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let app = step.app, let combo = step.combo.flatMap(PickyDeviceControlSafetyPolicy.parseCombo) else {
            throw StepStop.refused(.correctRequest, "key needs an app and a combo.")
        }
        let located = try await locate(app: app, window: step.window, run: run)
        let tracked = try await readWindow(located, run: run, settle: false)
        try await requireApproval(run)
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        try await approachMascot(element: nil, window: tracked, run: run)
        var args: [String: JSONValue] = ["pid": .number(Double(located.pid)), "window_id": .number(Double(located.windowID))]
        let key = PickyDeviceControlSafetyPolicy.engineKeyName(combo.key)
        let tool: String
        if combo.modifiers.isEmpty {
            tool = "press_key"
            args["key"] = .string(key)
        } else {
            tool = "hotkey"
            args["keys"] = .array((combo.modifiers + [key]).map(JSONValue.string))
        }
        recordFront(run, op: step.op, located: located)
        let result = try await dispatching(step, windowID: located.windowID) { try await call(tool, args, run: run, session: located.route == .browser ? browserSessions[located.windowID]?.label : nil) }
        return try await finishInput(step, index: index, tracked: tracked, element: PickyDeviceControlElement(row: -1, role: .window), outcome: ActionOutcome(result: result), run: run)
    }

    private func executeMenu(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let app = step.app, let path = step.path, !path.isEmpty else { throw StepStop.refused(.correctRequest, "menu needs an app and a path.") }
        var located = try await locate(app: app, window: nil, run: run)
        var tracked = try await readWindow(located, run: run, settle: false)
        try await requireApproval(run)
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        try await approachMascot(element: nil, window: tracked, run: run)
        recordFront(run, op: step.op, located: located)
        var result = try await invokeMenu(step, path: path, located: located, run: run)
        // An app's menu belongs to its key window. The engine names that window when it refuses ours;
        // nothing was sent, so asking again with the window it names is safe. Once only.
        if result.isError, result.code == PickyCuaEngineParsing.windowNotKeyCode,
           let keyWindowID = PickyCuaEngineParsing.menuKeyWindowID(from: result), keyWindowID != located.windowID,
           let keyWindow = try? await locate(app: app, window: nil, run: run, windowID: keyWindowID),
           let keyTracked = try? await readWindow(keyWindow, run: run, settle: false) {
            if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
            located = keyWindow
            tracked = keyTracked
            result = try await invokeMenu(step, path: path, located: located, run: run)
        }
        return try await finishInput(step, index: index, tracked: tracked, element: PickyDeviceControlElement(row: -1, role: .window), outcome: ActionOutcome(result: result), run: run)
    }

    private func invokeMenu(_ step: PickyDeviceControlStep, path: [String], located: LocatedWindow, run: Run) async throws -> PickyCuaToolResult {
        try await dispatching(step, windowID: located.windowID) {
            try await call("invoke_menu", [
                "pid": .number(Double(located.pid)), "window_id": .number(Double(located.windowID)), "path": .array(path.map(JSONValue.string)),
            ], run: run, session: located.route == .browser ? browserSessions[located.windowID]?.label : nil)
        }
    }

    // MARK: - Open and confirm

    private func executeOpen(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        if let url = step.url { return try await openAddress(url, step: step, index: index, run: run) }
        guard let bundleID = step.app else { throw StepStop.refused(.correctRequest, "open needs a url or an app.") }
        if step.window != nil { throw StepStop.refused(.correctRequest, "open takes window only with a url and an app.") }
        try checkNotBlocked(bundleID, run: run)
        try await requireApproval(run)
        let result = try await call("launch_app", ["bundle_id": .string(bundleID)], run: run)
        var out = base(step, index)
        if result.isError { return refused(out, by: result) }
        out.dispatched = true
        knownApps = (try? await call("list_apps", [:], run: run)).map(PickyCuaEngineParsing.apps(from:)) ?? knownApps
        if knownApps.contains(where: { $0.bundleID == bundleID && $0.isRunning }) {
            out.effect = .confirmed
            out.evidence = .verifiedChange
            out.retrySafe = true
        } else {
            out.effect = .unverifiable
            out.evidence = .deliveryAccepted
            out.detail = "The app was asked to launch but is not listed as running yet."
        }
        return out
    }

    /// `open` with a url: alone, in Picky's own window, which first receives the site's Chrome cookies; with a browser
    /// app, in the tab in front of the user's own window, like typing it in its address bar. Either way the step waits
    /// for the page and ends with it, so the caller acts on it without a snapshot of its own.
    private func openAddress(_ url: String, step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        if let app = step.app {
            guard PickyDeviceControlSafetyPolicy.route(forBundleID: app) == .browser else {
                throw StepStop.refused(.correctRequest, "open with a url and an app works for Chrome, Edge, or Brave. Give only url to open the address in Picky's own browser window.")
            }
            try checkNotBlocked(app, run: run)
        }
        try await requireApproval(run, extraBundleID: step.app ?? "com.google.Chrome")
        let reused = step.app == nil && browserSessions.pickyBrowser(run) != nil
        var (located, session, signIn) = try await openTarget(for: url, app: step.app, window: step.window, run: run)
        var urlBefore = windows[located.windowID]?.url
        var result = try await browserSessions.navigate(session, to: url, run: run)
        if result.isError, reused {
            // A Picky window left from an earlier run may have been closed by the engine meanwhile: one fresh try.
            await browserSessions.endBrowserSession(label: session.label, run: run)
            (located, session, signIn) = try await openTarget(for: url, app: nil, window: nil, run: run)
            urlBefore = nil
            result = try await browserSessions.navigate(session, to: url, run: run)
        }
        var out = base(step, index)
        if result.isError { return refused(out, by: result) }
        receipts.invalidate(windowID: located.windowID)
        out.dispatched = true
        let page = await waitForPage(located, url: url, before: urlBefore, run: run)
        let target = step.app.map { "the tab in front of your \(displayName(forBundleID: $0)) window" }
            ?? "the Picky browser window, a separate profile that stays open for later runs"
        (out.effect, out.evidence, out.detail) = PickyDeviceControlGrading.pageArrival(arrived: page.arrived, at: page.page?.url, sentTo: target)
        out.detail = [out.detail, signIn].compactMap { $0 }.joined(separator: " ")
        out.snapshot = page.page.map { render($0, query: nil, max: nil) }
        return out
    }

    private func openTarget(for url: String, app: String?, window: String?, run: Run) async throws -> (LocatedWindow, BrowserSession, String?) {
        if let app {
            let located = try await locateUserBrowser(app, window: window, run: run)
            return (located, try await browserSessions.userBrowserSession(for: located, run: run), nil)
        }
        let session = try await browserSessions.ensurePickyBrowser(run)
        let located = LocatedWindow(pid: session.pid, windowID: session.windowID, title: "", bundleID: "com.google.Chrome", route: .browser, frame: nil)
        return (located, session, await browserSessions.bringSignIn(for: url, into: session, run: run))
    }

    private func refused(_ out: PickyDeviceControlStepResult, by result: PickyCuaToolResult) -> PickyDeviceControlStepResult {
        var out = out
        out.effect = .refused
        out.evidence = .requestRefused
        out.next = PickyDeviceControlGrading.next(forEngineCode: result.code)
        out.detail = result.message
        return out
    }

    private func executeConfirm(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        switch await askUser(run, kind: .confirm(label: step.label ?? ""), appNames: []) {
        case .allowed: break
        case .declined: throw approvalStop(run, "The user did not confirm this step.")
        case .outOfTime: throw approvalStop(run, Self.approvalOutOfTimeDetail)
        }
        var result = base(step, index)
        result.effect = .confirmed
        result.detail = "The user confirmed."
        return result
    }

    // MARK: - Page dialogs, files, scrolling, hovering (design 8.5.5)

    private func executeDialog(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let app = step.app, let action = step.action, action == .accept || action == .dismiss else {
            throw StepStop.refused(.correctRequest, "dialog needs an app and an action, accept or dismiss.")
        }
        let located = try await locate(app: app, window: step.window, run: run)
        let session = located.route != .browser ? nil
            : located.isUserBrowser ? try await browserSessions.userBrowserSession(for: located, run: run) : browserSessions[located.windowID]
        guard let session else {
            throw StepStop.refused(.correctRequest, "dialog answers a web page's own alert, confirm, or prompt. For an app's dialog, click its button.")
        }
        guard let dialog = try await browserSessions.openDialog(in: session, run: run) else {
            throw StepStop.refused(.observeBeforeRetry, "No page dialog is open in this tab.")
        }
        try await requireApproval(run)
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        let answer = try await browserSessions.answerDialog(dialog.id, accept: action == .accept, text: step.text, in: session, run: run)
        var out = base(step, index)
        if answer.isError { return refused(out, by: answer) }
        receipts.invalidate(windowID: located.windowID)
        out.dispatched = true
        out.effect = .confirmed
        out.evidence = .verifiedChange
        out.detail = "The \(dialog.kind) dialog was \(action == .accept ? "accepted" : "dismissed")."
        out.snapshot = (try? await readWindow(located, run: run, settle: false)).map { render($0, query: nil, max: nil) }
        return out
    }

    /// Files into a web page. A row marked [upload] (a file input) takes them through the engine; in Picky's own
    /// window, a button that opens a file picker takes them through the intercepted picker. Files leave the Mac, so
    /// the user is asked every time, with their names.
    private func executeUpload(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let target = step.target, let files = step.files, !files.isEmpty else { throw StepStop.refused(.correctRequest, "upload needs a target and files.") }
        if let refusal = PickyDeviceControlSafetyPolicy.uploadRefusal(files) { throw StepStop.refused(.blockedTarget, refusal) }
        let (tracked, element) = try await resolve(target, timeoutMs: step.timeoutMs, run: run)
        guard tracked.located.route == .browser, let session = browserSessions[tracked.located.windowID] else {
            throw StepStop.refused(.correctRequest, "upload puts files into a web page in Chrome, Edge, or Brave. In another app, use its own open or attach command.")
        }
        let takesFiles = element.actions.contains("upload")
        if !takesFiles, session.kind != .picky {
            throw StepStop.refused(.correctRequest, "In your own browser window Picky fills only rows marked [upload]. This row opens a file picker: open the page in Picky's browser window (open with only a url) to upload through it.", snapshot: render(tracked, query: nil, max: nil))
        }
        let appName = displayName(forBundleID: tracked.located.bundleID)
        switch await askUser(run, kind: .upload(appName: appName, fileNames: files.map { ($0 as NSString).lastPathComponent }), appNames: [appName]) {
        case .allowed: break
        case .declined: throw approvalStop(run, "The user did not allow uploading these files.")
        case .outOfTime: throw approvalStop(run, Self.approvalOutOfTimeDetail)
        }
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        var args = try browserArgs(tracked, element)
        let outcome: ActionOutcome
        if takesFiles {
            args["files"] = .array(files.map(JSONValue.string))
            outcome = ActionOutcome(result: try await dispatching(step, windowID: tracked.located.windowID) { try await call("browser_set_input_files", args, run: run, session: session.label) })
        } else {
            let picked = await browserSessions.uploadThroughFileChooser(files, session: session, pageURL: tracked.url, run: run) { [unowned self] in
                try await self.call("browser_click", args, run: run, session: session.label)
            }
            switch picked {
            case .uploaded(let click): outcome = ActionOutcome(result: click)
            case .clickRefused(let click): outcome = ActionOutcome(result: click)
            case .unsupported: throw StepStop.refused(.correctRequest, "Picky can upload through a file picker only in its own browser window.")
            case .noPicker, .failed:
                receipts.invalidate(windowID: tracked.located.windowID)
                let reason = if case .failed(let reason) = picked { reason } else { "the click opened no file picker" }
                throw StepStop(effect: .partial, evidence: .deliveryAccepted, retrySafe: false, next: .observeBeforeRetry,
                               detail: "The upload did not go through: \(reason). Take a snapshot; a row marked [upload] takes files directly.", dispatched: true)
            }
        }
        return try await finishInput(step, index: index, tracked: tracked, element: element, outcome: outcome, run: run)
    }

    /// Moves the view; runs without asking, like looking. A target scrolls the area it is in; without one, the
    /// window scrolls by pages (in a web page: the page itself, or its only scrollable area).
    private func executeScroll(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let direction = step.direction else { throw StepStop.refused(.correctRequest, "scroll needs a direction: up, down, left, or right.") }
        let amount = max(1, min(step.amount ?? 3, 20))
        var tracked: TrackedWindow
        var element: PickyDeviceControlElement?
        if let target = step.target {
            (tracked, element) = try await resolve(target, timeoutMs: nil, run: run, includesText: true)
        } else {
            guard let app = step.app else { throw StepStop.refused(.correctRequest, "scroll needs a target or an app.") }
            tracked = try await readWindow(try await locate(app: app, window: step.window, run: run), run: run, settle: false)
        }
        let outcome: ActionOutcome
        if tracked.located.route == .browser {
            let scrollable = tracked.elements.filter { $0.actions.contains("scroll") }
            guard let area = element ?? scrollable.first(where: { $0.role == .window }) ?? (scrollable.count == 1 ? scrollable.first : nil) else {
                throw StepStop.refused(.correctRequest, "Give scroll a target: a row marked [scroll], or the area's own row.", snapshot: render(tracked, query: nil, max: nil))
            }
            guard area.actions.contains("scroll") || area.actions.contains("pointer") else {
                throw StepStop.refused(.correctRequest, "That row does not scroll. Target a row marked [scroll].", snapshot: render(tracked, query: nil, max: nil))
            }
            var args = try browserArgs(tracked, area)
            args["action"] = .string("scroll")
            let pixels = Double(amount * 200)
            args[direction == .up || direction == .down ? "delta_y" : "delta_x"] = .number(direction == .up || direction == .left ? -pixels : pixels)
            element = area
            outcome = ActionOutcome(result: try await dispatching(step, windowID: tracked.located.windowID) { try await call("browser_pointer", args, run: run, session: browserSessions[tracked.located.windowID]?.label) })
        } else {
            var args: [String: JSONValue] = [
                "pid": .number(Double(tracked.located.pid)), "window_id": .number(Double(tracked.located.windowID)),
                "direction": .string(direction.rawValue), "amount": .number(Double(amount)),
            ]
            if let element { args["element_token"] = token(tracked, element) } else { args["by"] = .string("page") }
            recordFront(run, op: step.op, located: tracked.located)
            outcome = ActionOutcome(result: try await dispatching(step, windowID: tracked.located.windowID) { try await call("scroll", args, run: run) })
        }
        return try await finishInput(step, index: index, tracked: tracked, element: element ?? PickyDeviceControlElement(row: -1, role: .window), outcome: outcome, run: run)
    }

    /// Rests the pointer on a button or link of a web page, for what shows only then (menus, tooltips). Elsewhere it
    /// would move the user's own pointer, so it is refused.
    private func executeHover(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let target = step.target else { throw StepStop.refused(.correctRequest, "hover needs a target.") }
        let (tracked, element) = try await resolve(target, timeoutMs: step.timeoutMs, run: run)
        guard tracked.located.route == .browser else {
            throw StepStop.refused(.correctRequest, "hover works on web pages only; in other apps it would move your pointer.")
        }
        guard element.actions.contains("pointer") else {
            throw StepStop.refused(.correctRequest, "That row does not take the pointer. Hover works on buttons and links.", snapshot: render(tracked, query: nil, max: nil))
        }
        var args = try browserArgs(tracked, element)
        args["action"] = .string("hover")
        let outcome = ActionOutcome(result: try await dispatching(step, windowID: tracked.located.windowID) { try await call("browser_pointer", args, run: run, session: browserSessions[tracked.located.windowID]?.label) })
        return try await finishInput(step, index: index, tracked: tracked, element: element, outcome: outcome, run: run)
    }

    // MARK: - Browsers

    /// Reads the tab until the page is there (`PickyDeviceControlGrading.pageArrived`) or `pageLoadTimeout` passes.
    private func waitForPage(_ located: LocatedWindow, url: String, before: String?, run: Run) async -> (page: TrackedWindow?, arrived: Bool) {
        let limit = min(now() + configuration.pageLoadTimeout, run.deadline)
        var last: TrackedWindow?
        while true {
            if let page = try? await readWindow(located, run: run, settle: false) {
                last = page
                if PickyDeviceControlGrading.pageArrived(requested: url, at: page.url, before: before, hasRows: !page.elements.isEmpty) { return (page, true) }
            }
            if now() >= limit || interruptionStop(run) != nil { return (last, false) }
            try? await sleep(.milliseconds(400))
        }
    }

    /// The title of the user's own Chrome main window, which names the profile in use; the front app's process first.
    private func userChromeWindowTitle() -> String? {
        let pickyPIDs = Set(browserSessions.pickyPIDs)
        let front = frontApplication()?.pid
        let pids = Set(knownApps.filter { $0.bundleID == "com.google.Chrome" && $0.isRunning }.map(\.pid) + runningPIDs("com.google.Chrome"))
            .subtracting(pickyPIDs).sorted { ($0 == front ? 0 : 1, $0) < ($1 == front ? 0 : 1, $1) }
        let titles = pids.compactMap { mainWindowTitle($0) }
        return titles.first { $0.contains(" - Chrome - ") } ?? titles.first
    }
}
