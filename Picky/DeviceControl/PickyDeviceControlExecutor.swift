//
//  PickyDeviceControlExecutor.swift
//  Picky
//
//  Runs a device control IR request step by step (docs/device-control-design.md 8.5). It enforces
//  the safety rules in one place: blocked apps, no questions before an input (only a `confirm` step asks), snapshot
//  receipts, background delivery only, and stopping when the user takes the target back. The
//  engine is reached only through `PickyCuaDriverCalling`. Native apps only, through accessibility:
//  Google Chrome pages are `picky chrome`'s (design 8.10), which is checked through the `authorize` step.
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
        /// The pause between two reads while a target is not there yet. Each poll is a whole window read, which took
        /// 15 to 150 ms in Telegram and Zed and up to 1 s in KakaoTalk (2026-12-16), so a longer pause mostly adds lag.
        var pollInterval: Duration = .milliseconds(150)
        /// After an input whose first re-read shows no change, the window is watched this long before the step is
        /// called a no-op: apps can apply an action a moment after it is delivered.
        var noChangeWatch: TimeInterval = 0.35
        /// How often the window is read again while it is watched, when a read is quick enough to fit in.
        var noChangeRecheck: TimeInterval = 0.1
        var callTimeout: TimeInterval = 30
        /// Where `screenshot` steps save window pictures, and pointer steps keep theirs for a moment.
        var screenshotDirectory: URL = PickyDeviceControlPointer.defaultScreenshotDirectory
    }

    // Run state lives in PickyDeviceControlRunState.swift; the short names keep the step code readable.
    private typealias StepStop = PickyDeviceControlStepStop
    private typealias LocatedWindow = PickyDeviceControlLocatedWindow
    private typealias TrackedWindow = PickyDeviceControlTrackedWindow
    private typealias LastInput = PickyDeviceControlLastInput
    private typealias PendingFront = PickyDeviceControlPendingFront
    private typealias Run = PickyDeviceControlRun

    private let logger = PickyLog.logger(.agentClient)
    private let engine: PickyCuaDriverCalling
    private let approver: PickyDeviceControlApproving
    private let presenter: PickyDeviceControlPresenting
    /// Told when `picky chrome` may connect to Chrome, so Chrome's allow dialog can be answered for the user.
    private let consentWatcher: PickyChromeConsentWatching?
    private let intervention: PickyDeviceControlIntervening
    private let configuration: Configuration
    private let isAccessibilityTrusted: () -> Bool
    private let isEngineAvailable: () -> Bool
    private let isGuideActive: () -> Bool
    private let userSettings: PickyDeviceControlSettingsAccess
    private let now: () -> TimeInterval
    private let frontApplication: () -> PickyDeviceControlFrontRestorePolicy.App?
    private let mainWindowTitle: (Int) -> String?
    private let runningPIDs: (String) -> [Int]
    private let windowStackOrder: () -> [Int]
    private let runningAppName: (String) -> String?
    private let activateApplication: (PickyDeviceControlFrontRestorePolicy.App) -> Void
    private let sleep: (Duration) async throws -> Void
    private let chooseInOpenPanel: (PickyOpenPanelRequest) async -> PickyDeviceControlOpenPanel.Outcome
    /// Raised by `cancel()` for a `choose_file` walk, which runs off the main actor.
    private var openPanelCancel = PickyOpenPanelCancelFlag()

    private var receipts = PickyDeviceControlReceiptStore()
    private var windows: [Int: TrackedWindow] = [:]
    private var knownApps: [PickyCuaAppInfo] = []
    private var readWindowIDs: Set<Int> = []
    /// The window size the caller last saw, by window ID: from a `screenshot` or a `snapshot` with `frames`. A `pointer`
    /// position in the window is refused when the window no longer has it.
    private var seenWindowSizes: [Int: CGSize] = [:]
    private var activeRun: Run?
    private var cancelRequested = false
    /// Ends the engine call in flight, if any, so a cancel does not wait for it.
    private var abortInFlightCall: (() -> Void)?
    /// The mascot's approach in flight, if any; a cancel ends it at once instead of waiting out the flight.
    private var approachTask: Task<Void, Never>?
    /// The engine process the receipts and windows above belong to.
    private var knownEngineGeneration: Int?

    var isBusy: Bool { activeRun != nil }

    init(
        engine: PickyCuaDriverCalling,
        approver: PickyDeviceControlApproving,
        presenter: PickyDeviceControlPresenting,
        intervention: PickyDeviceControlIntervening,
        consentWatcher: PickyChromeConsentWatching? = nil,
        configuration: Configuration = Configuration(),
        isAccessibilityTrusted: @escaping () -> Bool = { AXIsProcessTrusted() },
        isEngineAvailable: @escaping () -> Bool = { PickyCuaDriverLocator.locate() != nil },
        isGuideActive: @escaping () -> Bool = { false },
        userSettings: PickyDeviceControlSettingsAccess = .standard,
        now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        frontApplication: @escaping () -> PickyDeviceControlFrontRestorePolicy.App? = PickyDeviceControlSystem.frontApplication,
        mainWindowTitle: @escaping (Int) -> String? = PickyDeviceControlSystem.mainWindowTitle,
        runningPIDs: @escaping (String) -> [Int] = PickyDeviceControlSystem.runningPIDs,
        windowStackOrder: @escaping () -> [Int] = PickyDeviceControlSystem.windowStackOrder,
        runningAppName: @escaping (String) -> String? = PickyDeviceControlSystem.runningAppName,
        activateApplication: @escaping (PickyDeviceControlFrontRestorePolicy.App) -> Void = PickyDeviceControlSystem.activate,
        sleep: @escaping (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        chooseInOpenPanel: @escaping (PickyOpenPanelRequest) async -> PickyDeviceControlOpenPanel.Outcome = PickyDeviceControlOpenPanel.chooseInApp
    ) {
        self.engine = engine
        self.approver = approver
        self.presenter = presenter
        self.consentWatcher = consentWatcher
        self.intervention = intervention
        self.configuration = configuration
        self.isAccessibilityTrusted = isAccessibilityTrusted
        self.isEngineAvailable = isEngineAvailable
        self.isGuideActive = isGuideActive
        self.userSettings = userSettings
        self.now = now
        self.frontApplication = frontApplication
        self.mainWindowTitle = mainWindowTitle
        self.runningPIDs = runningPIDs
        self.windowStackOrder = windowStackOrder
        self.runningAppName = runningAppName
        self.activateApplication = activateApplication
        self.sleep = sleep
        self.chooseInOpenPanel = chooseInOpenPanel
    }

    /// Stops the active run: the engine call in flight is abandoned (an input already sent may still land,
    /// and its step then reports `partial`), a waiting `confirm` question is withdrawn, and no further step starts.
    /// Does nothing when no run is active.
    func cancel() {
        guard activeRun != nil else { return }
        cancelRequested = true
        openPanelCancel.raise()
        approver.cancelPending()
        abortInFlightCall?()
        approachTask?.cancel()
    }

    /// The caller's turn ended: its marks stop waiting for another run (design 8.12).
    func callerTurnEnded(sessionID: String) {
        presenter.callerTurnEnded(sessionID: sessionID)
    }

    // MARK: - Run

    func run(_ request: PickyDeviceControlRequest) async -> PickyDeviceControlRunResult {
        let settings = userSettings.read()
        guard settings.isEnabled else {
            return .refused(next: .turnedOff, detail: "Device control is turned off in Picky settings.")
        }
        // A run of authorize steps only checks (picky chrome, design 8.10): it touches no app, so it needs neither
        // Accessibility nor the engine, and it neither waits for another run nor leaves state for the next one. A native
        // run that is busy, or one the user took over from, must not stop `picky chrome` commands.
        if !request.steps.isEmpty, request.steps.allSatisfy(\.op.isSurfaceCheck) {
            return authorizeOnly(request, settings: settings)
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
        openPanelCancel = PickyOpenPanelCancelFlag()
        intervention.begin()
        presenter.runStarted(caller: request.caller)
        // Only a run that went through to its end leaves its marks waiting for the caller's next run.
        var awaitsNextRun = false
        try? FileManager.default.removeItem(at: pointerScratchDirectory)
        defer {
            try? FileManager.default.removeItem(at: pointerScratchDirectory)
            intervention.end()
            presenter.runEnded(awaitsNextRun: awaitsNextRun)
            activeRun = nil
        }

        do {
            _ = try await call("start_session", ["session": .string(run.nativeSession)], run: run)
            knownApps = (try? await call("list_apps", [:], run: run)).map(PickyCuaEngineParsing.apps(from:)) ?? []
        } catch {
            if error is CancellationError { return .refused(next: .cancelled, detail: "The run was cancelled.") }
            return .refused(next: .engineUnavailable, detail: describe(error))
        }

        var results: [PickyDeviceControlStepResult] = []
        var status = PickyDeviceControlRunResult.Status.completed
        for (index, step) in request.steps.enumerated() {
            restoreFrontIfNeeded(run)
            if let stop = interruptionStop(run) {
                results.append(finish(stop, index: index, step: step, elapsed: 0))
                status = .stopped
                break
            }
            presenter.stepStarted(appName: appName(for: step))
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
        awaitsNextRun = status == .completed && !cancelRequested
        return PickyDeviceControlRunResult(
            status: status,
            steps: results,
            snapshotRefs: run.snapshotRefs.isEmpty ? nil : run.snapshotRefs
        )
    }

    /// The check `picky chrome` sends before each command (design 8.10): the block lists, and with files the upload path
    /// policy. It asks nothing, calls no engine, and holds no run state, so it neither waits for a native run nor
    /// inherits one's interruption. Every refusal is a refused run, which the CLI ends with exit 2.
    private func authorizeOnly(_ request: PickyDeviceControlRequest, settings: PickyDeviceControlUserSettings) -> PickyDeviceControlRunResult {
        if let refusal = preflightRefusal(request, settings: settings) { return refusal }
        var results: [PickyDeviceControlStepResult] = []
        for (index, step) in request.steps.enumerated() {
            if let (next, detail) = Self.authorizeRefusal(step) { return refusedAt(index, step, next, detail) }
            results.append(surfaceCheckResult(step, index: index, caller: request.caller))
        }
        return PickyDeviceControlRunResult(status: .completed, steps: results, snapshotRefs: nil)
    }

    /// The answer to an allowed authorize or indicate step. `indicate` marks the window showing the tab the other
    /// surface acted on (design 8.11); nothing is sent to any app.
    private func surfaceCheckResult(_ step: PickyDeviceControlStep, index: Int, caller: PickyDeviceControlCaller) -> PickyDeviceControlStepResult {
        var out = base(step, index)
        out.effect = .confirmed
        out.evidence = .verifiedChange
        out.detail = "Allowed."
        if step.op == .indicate, let app = step.app, let title = step.title {
            presenter.tabOperated(bundleID: app, appName: displayName(forBundleID: app), pageTitle: title, titleIsCut: step.titleCut == true, caller: caller)
            out.detail = "Shown."
        }
        if step.op == .consentWatch, let active = step.active {
            consentWatcher?.setWatching(active, caller: caller)
            out.detail = active ? "Watching." : "Stopped."
        }
        return out
    }

    /// Why an authorize or indicate step cannot be allowed, apart from the turned-off setting and the block lists.
    private static func authorizeRefusal(_ step: PickyDeviceControlStep) -> (PickyDeviceControlNext, String)? {
        guard step.app != nil else { return (.correctRequest, "\(step.op.rawValue) needs an app.") }
        if step.op == .indicate, (step.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return (.correctRequest, "indicate needs the tab's title.")
        }
        if step.op == .consentWatch, step.active == nil {
            return (.correctRequest, "consent_watch needs active.")
        }
        if let files = step.files, !files.isEmpty, let refusal = PickyDeviceControlSafetyPolicy.uploadRefusal(files) {
            return (.blockedTarget, refusal)
        }
        return nil
    }

    /// One notice line per step: where the time went. The log is the only place a slow step can be told apart
    /// from a slow `confirm` answer or a long mascot flight; it changes nothing the run does.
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
        if state == nil, interruptionStop(run) == nil {
            state = try? await readWindow(input.located, run: run, settle: false)
        }
        if let state { results[last].snapshot = [render(state, query: nil, max: nil), input.opened].compactMap { $0 }.joined(separator: "\n\n") }
    }

    // MARK: - Preflight and gating

    private func preflightRefusal(_ request: PickyDeviceControlRequest, settings: PickyDeviceControlUserSettings) -> PickyDeviceControlRunResult? {
        for (index, step) in request.steps.enumerated() {
            for bundleID in declaredBundleIDs(step) {
                if PickyDeviceControlSafetyPolicy.isBlocked(bundleID: bundleID, pickyBundleID: configuration.pickyBundleID) {
                    return refusedAt(index, step, .blockedTarget, "Picky does not operate \(bundleID): terminals, password managers, system settings, and Picky itself are off limits.")
                }
                if PickyDeviceControlSafetyPolicy.matches(bundleID: bundleID, anyOf: settings.blockedBundleIDs) {
                    return refusedAt(index, step, .blockedTarget, Self.userBlockedDetail(bundleID))
                }
            }
            // Chromium pages do not answer accessibility input (plan 2.6); Chrome's are picky chrome's. The authorize
            // check picky chrome sends names Chrome, and `open` only launches the app, which picky chrome needs when
            // Chrome is not running.
            if !step.op.isSurfaceCheck, step.op != .open, let browser = declaredBundleIDs(step).first(where: PickyDeviceControlSafetyPolicy.browserBundleIDs.contains) {
                return refusedAt(index, step, .correctRequest, Self.browserDetail(browser))
            }
            if step.op == .key {
                guard let combo = step.combo.flatMap(PickyDeviceControlSafetyPolicy.parseCombo) else {
                    return refusedAt(index, step, .correctRequest, "The key combo is not valid. Use names like enter, cmd+s, or shift+tab.")
                }
                if let reason = PickyDeviceControlSafetyPolicy.refusalReason(forCombo: combo) {
                    return refusedAt(index, step, .blockedTarget, reason)
                }
            }
        }
        return nil
    }

    private func refusedAt(_ index: Int, _ step: PickyDeviceControlStep, _ next: PickyDeviceControlNext, _ detail: String) -> PickyDeviceControlRunResult {
        var result = PickyDeviceControlRunResult.refused(op: step.op.rawValue, next: next, detail: detail)
        result.steps[0].index = index
        return result
    }

    static func browserDetail(_ bundleID: String) -> String {
        bundleID == "com.google.Chrome"
            ? "Google Chrome pages are operated with picky chrome (list_pages, take_snapshot, click), not picky device."
            : "Picky does not operate pages in \(bundleID). Use Google Chrome through picky chrome, or Safari through picky device."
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

    private static let approvalOutOfTimeDetail = "This run ran out of time to ask you."

    /// A no to a `confirm` question. A cancel that withdrew the question is a cancel, not a refusal.
    private func approvalStop(_ run: Run, _ detail: String) -> StepStop {
        if cancelRequested { return interruptionStop(run) ?? StepStop.refused(.needsApproval, detail) }
        return StepStop.refused(.needsApproval, detail)
    }

    private enum AskOutcome { case allowed, declined, outOfTime }

    /// One `confirm` question to the user: the only time a run asks (design 8.10). All asks of a run share one
    /// waiting allowance, so a run cannot keep the daemon's wait open by asking again and again; once it is spent
    /// the answer is no, and the run says that it ran out of time rather than that the user declined.
    private func askUser(_ run: Run, label: String) async -> AskOutcome {
        guard run.approvalWaitRemaining > 0 else { return .outOfTime }
        let asked = now()
        let decision = await approver.requestApproval(PickyDeviceControlApprovalRequest(
            kind: .confirm(label: label),
            isRemote: run.request.caller.origin == .remote,
            timeout: run.approvalWaitRemaining
        ))
        let waited = max(0, now() - asked)
        run.stepApprovalWait += waited
        run.approvalWaitRemaining = max(0, run.approvalWaitRemaining - waited)
        // Waiting for the user is not the run's work budget.
        run.deadline += waited
        if decision.isAllow { return .allowed }
        return run.approvalWaitRemaining <= 0 ? .outOfTime : .declined
    }

    private func bundleID(ofRef ref: String) -> String? {
        guard let parsed = PickyDeviceControlReceiptStore.parse(ref) else { return nil }
        return windows[parsed.windowID]?.located.bundleID
    }

    private func displayName(forBundleID bundleID: String) -> String {
        // `knownApps` is empty outside a native run, so a `picky chrome` check falls back to the running app's own name.
        knownApps.first(where: { $0.bundleID == bundleID })?.name
            ?? runningAppName(bundleID)
            ?? bundleID.split(separator: ".").last.map(String.init) ?? bundleID
    }

    private func appName(for step: PickyDeviceControlStep) -> String? {
        if let app = declaredBundleIDs(step).first { return displayName(forBundleID: app) }
        if case .ref(let ref)? = step.target, let bundle = bundleID(ofRef: ref) { return displayName(forBundleID: bundle) }
        return nil
    }

    // MARK: - Engine calls

    /// The inputs whose answer the engine holds while it watches for a window the input opened (up to 300 ms on macOS).
    /// Picky re-reads the window and looks for popups itself after every input (`finishInput`), so it asks for the
    /// answer as soon as the input is delivered (`post_action_wait: "none"`, Cua 0.73.0 on). The engine's watch and its
    /// focus-steal guard keep running after it answers; only the "Action opened new window(s)" sentence, which Picky does
    /// not read, goes away (design 8.7).
    static let inputToolsAnsweredWithoutWaiting: Set<String> = ["click", "set_value", "type_text", "press_key", "hotkey", "scroll"]

    private func call(_ tool: String, _ arguments: [String: JSONValue], run: Run, session: String? = nil, timeout: TimeInterval? = nil) async throws -> PickyCuaToolResult {
        var args = arguments
        args["session"] = .string(session ?? run.nativeSession)
        if Self.inputToolsAnsweredWithoutWaiting.contains(tool) { args["post_action_wait"] = .string("none") }
        if run.engineRestarted { throw PickyCuaDriverError.engineRestarted }
        let limit = boundedTimeout(timeout ?? configuration.callTimeout, run: run)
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
        seenWindowSizes = [:]
        knownApps = []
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
        case .scroll: return try await executeScroll(step, index: index, run: run)
        case .pointer: return try await executePointer(step, index: index, run: run)
        case .screenshot: return try await executeScreenshot(step, index: index, run: run)
        case .chooseFile: return try await executeChooseFile(step, index: index, run: run)
        case .authorize, .indicate, .consentWatch: return try await executeAuthorize(step, index: index, run: run)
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
        let (located, siblings) = try await locateWithSiblings(app: app, window: step.window, run: run)
        let tracked = try await readWindow(located, run: run, settle: true)
        var result = base(step, index)
        result.snapshot = render(tracked, query: step.query, max: step.max, frames: step.frames == true)
        // Named windows are shown alone; the app's window comes with its popups and the names of its other windows.
        if step.window == nil {
            for popup in await readAuxiliary(siblings, main: tracked, run: run) {
                let text = render(popup.window, query: step.query, max: step.max, frames: step.frames == true, kind: popup.kind)
                // With a query, a popup with no matching row (only its header and window line) is left out.
                if step.query == nil || text.split(separator: "\n").count > 2 { result.snapshot? += "\n\n" + text }
            }
            if let line = PickyDeviceControlAppWindows.othersLine(PickyDeviceControlAppWindows.others(of: siblings, besides: located.windowID)) {
                result.snapshot? += "\n\n" + line
            }
        }
        if step.frames == true, let frame = windowFrame(of: tracked) { seenWindowSizes[located.windowID] = frame.size }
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
            let (located, siblings) = try await locateWithSiblings(app: selector.app, window: selector.window, run: run)
            let tracked = try await readWindow(located, run: run, settle: false)
            // Without a window, a popup, menu, or alert the app shows in front is looked in first: it is what covers the window.
            if selector.window == nil {
                for popup in await readAuxiliary(siblings, main: tracked, run: run) {
                    let outcome = resolveSelector(selector, in: popup.window, includesText: includesText)
                    if case .missing = outcome { continue }
                    return outcome
                }
            }
            return resolveSelector(selector, in: tracked, includesText: includesText)
        }
    }

    private func resolveSelector(_ selector: PickyDeviceControlSelector, in tracked: TrackedWindow, includesText: Bool) -> Lookup {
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
        if PickyDeviceControlSafetyPolicy.matches(bundleID: bundleID, anyOf: run.settings.blockedBundleIDs) {
            throw StepStop.refused(.blockedTarget, Self.userBlockedDetail(bundleID))
        }
    }

    private static func userBlockedDetail(_ bundleID: String) -> String {
        "You blocked \(bundleID) in Picky settings, so Picky does not operate it."
    }

    /// `frames` adds the window's size and each row's place in it, for a `pointer` step.
    private func render(_ tracked: TrackedWindow, query: String?, max: Int?, frames: Bool = false, kind: PickyDeviceControlAppWindows.Kind? = nil) -> String {
        PickyDeviceControlSnapshotRenderer.render(
            windowID: tracked.located.windowID, snapshotID: tracked.snapshotID, title: tracked.located.title,
            elements: tracked.elements, query: query, max: max, truncated: tracked.truncated, textRows: tracked.textRows,
            framesIn: frames ? windowFrame(of: tracked) : nil, kind: kind?.rawValue
        )
    }

    /// The app's popups, menus, and alerts in front of `main`, read; one that cannot be read, has no rows, or is a menu
    /// the main tree already lists is left out.
    private func readAuxiliary(_ siblings: [PickyCuaWindowInfo], main: TrackedWindow, run: Run) async -> [(window: TrackedWindow, kind: PickyDeviceControlAppWindows.Kind)] {
        var read: [(window: TrackedWindow, kind: PickyDeviceControlAppWindows.Kind)] = []
        for popup in PickyDeviceControlAppWindows.auxiliary(of: siblings, besides: main.located.windowID)
        where !PickyDeviceControlAppWindows.isShownByMainTree(popup.window, mainElements: main.elements) {
            let located = LocatedWindow(pid: popup.window.pid, windowID: popup.window.windowID, title: popup.window.title, bundleID: main.located.bundleID, frame: popup.window.bounds)
            guard let tracked = try? await readWindow(located, run: run, settle: false), tracked.elements.contains(where: { $0.role != .window }) else { continue }
            read.append((tracked, popup.kind))
        }
        return read
    }

    /// The ids of the app's popups, menus, and alerts now (the one acted in included), to tell whether an input opened or closed one.
    private func auxiliaryIDs(of located: LocatedWindow, run: Run) async -> Set<Int>? {
        guard let siblings = try? await windowCandidates(located.bundleID, run: run) else { return nil }
        return Self.popupIDs(siblings)
    }

    private static func popupIDs(_ siblings: [PickyCuaWindowInfo]) -> Set<Int> {
        Set(PickyDeviceControlAppWindows.auxiliary(of: siblings, besides: -1).map(\.window.windowID))
    }

    /// The window's frame in global points: its accessibility frame, else the one the window list gave.
    private func windowFrame(of tracked: TrackedWindow) -> CGRect? {
        tracked.elements.first(where: { $0.role == .window })?.frame ?? tracked.located.frame
    }

    // MARK: - Windows

    /// `windowID` names one exact window of the app (the engine's own answer), skipping the title filter.
    private func locate(app bundleID: String, window filter: String?, run: Run, windowID exactID: Int? = nil) async throws -> LocatedWindow {
        try await locateWithSiblings(app: bundleID, window: filter, run: run, windowID: exactID).window
    }

    /// The window a step names, and every window of the app as listed then.
    private func locateWithSiblings(
        app bundleID: String, window filter: String?, run: Run, windowID exactID: Int? = nil
    ) async throws -> (window: LocatedWindow, siblings: [PickyCuaWindowInfo]) {
        try checkNotBlocked(bundleID, run: run)
        if PickyDeviceControlSafetyPolicy.browserBundleIDs.contains(bundleID) { throw StepStop.refused(.correctRequest, Self.browserDetail(bundleID)) }
        let candidates = try await windowCandidates(bundleID, run: run)
        let window: PickyCuaWindowInfo
        if let exactID {
            guard let found = candidates.first(where: { $0.windowID == exactID }) else {
                throw StepStop.refused(.observeBeforeRetry, "Window \(exactID) of \(displayName(forBundleID: bundleID)) is gone.")
            }
            window = found
        } else {
            window = try pickWindow(candidates, matching: filter, bundleID: bundleID)
        }
        return (LocatedWindow(pid: window.pid, windowID: window.windowID, title: window.title, bundleID: bundleID, frame: window.bounds), candidates)
    }

    /// Every window of the app's running processes: the engine's and macOS's together, since the engine may list one
    /// process of a bundle only (measured 2026-10-31).
    private func windowCandidates(_ bundleID: String, run: Run) async throws -> [PickyCuaWindowInfo] {
        func pids() -> [Int] {
            let engine = knownApps.filter { $0.bundleID == bundleID && $0.isRunning }.map(\.pid)
            var seen = Set<Int>()
            return (engine + runningPIDs(bundleID)).filter { seen.insert($0).inserted }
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
        // Each call numbered its own windows from 0; only one process's numbers are comparable as they come.
        if Set(candidates.map(\.pid)).count > 1 {
            candidates = PickyDeviceControlWindowPicker.restacked(candidates, frontToBack: windowStackOrder())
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
        if settle || tracked.elements.count < 3, !readWindowIDs.contains(located.windowID) {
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
        let result = try await call("get_window_state", [
            "pid": .number(Double(located.pid)), "window_id": .number(Double(located.windowID)),
            "include_screenshot": .bool(false), "tree_format": .string("both"), "max_elements": .number(500),
        ], run: run)
        if result.isError {
            let code = result.code ?? ""
            if code == "window_id_not_found" { receipts.forget(windowID: located.windowID); windows[located.windowID] = nil }
            throw StepStop.refused(.observeBeforeRetry, code == "window_id_not_found" ? "The window is gone." : PickyDeviceControlEngineWording.detail(result.message, code: code))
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
            contentSignature: state.contentSignature, textRows: state.textRows
        )
    }

    private func watchTargets() {
        let tracked = Array(windows.values)
        intervention.watch(pids: Set(tracked.map(\.located.pid)), frames: tracked.compactMap(windowFrame(of:)))
    }

    // MARK: - Front app

    /// An input is about to go to this window: it carries the operated-window mark (design 8.11), and the user's
    /// front app is remembered so Picky's step does not leave the target in front. Reading the app's popups waits on
    /// the engine, so a cancel or the user taking over meanwhile is checked again before anything is sent.
    private func beginInput(_ run: Run, op: PickyDeviceControlOp, located: LocatedWindow) async throws {
        presenter.operating(windowID: located.windowID, caller: run.request.caller)
        recordFront(run, op: op, located: located)
        run.popupsBeforeInput = await auxiliaryIDs(of: located, run: run)
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
    }

    /// Remembers the user's front app right before an accessibility input is sent, so Picky's own step does not
    /// leave the target in front for good. Overwrites any earlier record: nothing pending carries over a step.
    private func recordFront(_ run: Run, op: PickyDeviceControlOp, located: LocatedWindow) {
        run.pendingFront = nil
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

    /// The ring marks the element and the mascot sets off for it (or, for `key` and `menu`, for the window); the
    /// caller dispatches when the presenter says so, which may be before the mascot lands (the action speed). A cancel
    /// or the user taking over before then ends the step before anything is sent.
    private func approachMascot(element: CGRect?, window tracked: TrackedWindow, run: Run) async throws {
        let target = PickyDeviceControlMascotTarget(element: element, window: windowFrame(of: tracked), windowID: tracked.located.windowID)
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

        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        try await approachMascot(element: element.frame, window: tracked, run: run)

        try await beginInput(run, op: step.op, located: tracked.located)
        let outcome = try await dispatching(step, windowID: tracked.located.windowID) { try await perform(step, tracked: tracked, element: element, run: run) }
        return try await finishInput(step, index: index, tracked: tracked, element: element, outcome: outcome, run: run)
    }

    private struct ActionOutcome {
        var result: PickyCuaToolResult?
        var note: String?
        /// A value or state a re-read must show for the step to count as confirmed.
        var expectValue: String?
        var expectChecked: Bool?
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

    /// Twice what the engine was measured to need for one typed character (design 8.7).
    static let valueWriteSecondsPerCharacter: TimeInterval = 0.04

    /// How long a `set_value` may take. Since Cua 0.73.0 the engine types a native text field's value one confirmed
    /// character at a time (1,000 characters took 21 s), so a long value outlasts the default call timeout while the
    /// engine is still typing it. The run's budget still bounds the call (`boundedTimeout`).
    private func valueWriteTimeout(_ value: String) -> TimeInterval {
        configuration.callTimeout + Double(value.utf16.count) * Self.valueWriteSecondsPerCharacter
    }

    private func perform(_ step: PickyDeviceControlStep, tracked: TrackedWindow, element: PickyDeviceControlElement, run: Run) async throws -> ActionOutcome {
        switch step.op {
        case .click:
            var args = axArgs(tracked, element)
            if let action = step.action, action != .press { args["action"] = .string(action.rawValue) }
            return ActionOutcome(result: try await call("click", args, run: run))

        case .set where step.checked != nil && step.value == nil:
            let wanted = step.checked ?? false
            return ActionOutcome(result: try await call("click", axArgs(tracked, element), run: run), expectChecked: wanted)

        case .set:
            let value = step.value ?? ""
            var args = axArgs(tracked, element)
            args["value"] = .string(value)
            var result = try await call("set_value", args, run: run, timeout: valueWriteTimeout(value))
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
            if step.replace == true {
                var args = axArgs(tracked, element)
                args["value"] = .string(text)
                return ActionOutcome(result: try await call("set_value", args, run: run, timeout: valueWriteTimeout(text)), expectValue: text)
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
        var outcome = outcome
        if let engineResult = outcome.result, engineResult.isError, PickyDeviceControlEngineWording.isAppBusyAnswer(engineResult.message) {
            // The press reached the app, which is busy with what it opened (a menu tracking the mouse, a modal alert).
            outcome.result = PickyCuaToolResult(isError: false, text: "", structured: ["effect": .string("unverifiable")])
            outcome.note = "The app did not answer in time, as it does while a menu or an alert it opened is up."
        }
        // The engine sent it and cannot say whether it took effect (an unconfirmed background Save): graded from the window
        // like any delivered input, but never as safe to repeat without looking first.
        var indeterminate = false
        if let engineResult = outcome.result, PickyDeviceControlGrading.isIndeterminate(code: engineResult.code, effect: engineResult.effect) {
            indeterminate = true
            outcome.result = PickyCuaToolResult(isError: false, text: "", structured: ["effect": .string("unverifiable")])
            outcome.note = [outcome.note, PickyDeviceControlGrading.indeterminateDetail(code: engineResult.code)].compactMap { $0 }.joined(separator: " ")
        }
        if let engineResult = outcome.result, engineResult.isError {
            let next = PickyDeviceControlGrading.next(forEngineCode: engineResult.code)
            let stale = engineResult.code == "stale_element_token"
            result.effect = .refused
            result.evidence = .requestRefused
            result.retrySafe = true
            result.next = stale ? .observeBeforeRetry : next
            result.detail = PickyDeviceControlEngineWording.detail(engineResult.message, code: engineResult.code, appName: displayName(forBundleID: tracked.located.bundleID))
            if step.op == .click, PickyDeviceControlGrading.isUnsupportedAction(code: engineResult.code, message: engineResult.message) {
                result.next = .correctRequest
                result.detail = PickyDeviceControlGrading.unsupportedActionDetail(action: step.action ?? .press)
            }
            result.snapshot = render(tracked, query: nil, max: nil)
            // The window that holds the keyboard is shown, so it can be answered without another look.
            if let focused = PickyDeviceControlEngineWording.focusedWindowID(in: engineResult.message), focused != tracked.located.windowID,
               let window = try? await locate(app: tracked.located.bundleID, window: nil, run: run, windowID: focused),
               let state = try? await readWindow(window, run: run, settle: false) {
                result.snapshot = render(state, query: nil, max: nil)
            }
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
        func reread() async -> TrackedWindow? { try? await readWindow(tracked.located, run: run, settle: false) }
        var readStarted = now()
        var after = await reread()
        var diff: PickyDeviceControlGrading.Diff = after.map(compare) ?? .unavailable
        if diff == .unchanged {
            // Apps can apply an action a moment after it is delivered. The window is read again until it shows a
            // change, and a no-op is called only from a read that began after the whole watch, as with the single
            // late read this replaced. A read too slow to finish inside the watch is not started early.
            let watchEnds = now() + configuration.noChangeWatch
            var readTime = max(0, now() - readStarted)
            for _ in 0..<8 {
                let left = watchEnds - now()
                let pause = left > configuration.noChangeRecheck + readTime ? configuration.noChangeRecheck : max(0, left)
                if pause > 0 { try? await sleep(.milliseconds(Int((pause * 1000).rounded(.up)))) }
                readStarted = now()
                guard let again = await reread() else { break }
                readTime = max(0, now() - readStarted)
                after = again
                diff = compare(again)
                if diff != .unchanged || readStarted >= watchEnds { break }
            }
        }
        var note = outcome.note
        // A popup, menu, or alert is a window of its own: opening or closing one changes nothing in this window's tree.
        var opened: String?
        if let before = run.popupsBeforeInput, let siblings = try? await windowCandidates(tracked.located.bundleID, run: run) {
            let main = after ?? tracked
            let nowShown = Self.popupIDs(siblings)
            let popups = await readAuxiliary(siblings.filter { !before.contains($0.windowID) }, main: main, run: run)
            if !popups.isEmpty {
                if diff != .changed { diff = .changed }
                note = [note, "It opened " + popups.map { "\($0.kind.rawValue) window \($0.window.located.windowID)" }.joined(separator: ", ") + ", shown below."].compactMap { $0 }.joined(separator: " ")
                opened = popups.map { render($0.window, query: nil, max: nil, kind: $0.kind) }.joined(separator: "\n\n")
            } else if diff != .changed, !before.subtracting(nowShown).isEmpty {
                diff = .changed
                note = [note, "A popup or menu of the app closed."].compactMap { $0 }.joined(separator: " ")
            }
        }

        run.lastInput = LastInput(index: index, located: tracked.located, after: after, opened: opened)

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
        result.retrySafe = grade.retrySafe && !indeterminate
        result.next = indeterminate && grade.effect != .changed ? .observeBeforeRetry : grade.next
        result.detail = [note, indeterminate ? nil : PickyDeviceControlGrading.detail(for: grade.effect, op: step.op)].compactMap { $0 }.joined(separator: " ")
        if result.detail?.isEmpty == true { result.detail = nil }
        if !result.allowsContinuing, let after { result.snapshot = [render(after, query: nil, max: nil), opened].compactMap { $0 }.joined(separator: "\n\n") }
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
        try await beginInput(run, op: step.op, located: located)
        let result = try await dispatching(step, windowID: located.windowID) { try await call(tool, args, run: run) }
        return try await finishInput(step, index: index, tracked: tracked, element: PickyDeviceControlElement(row: -1, role: .window), outcome: ActionOutcome(result: result), run: run)
    }

    private func executeMenu(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let app = step.app, let path = step.path, !path.isEmpty else { throw StepStop.refused(.correctRequest, "menu needs an app and a path.") }
        var located = try await locate(app: app, window: nil, run: run)
        var tracked = try await readWindow(located, run: run, settle: false)
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        try await approachMascot(element: nil, window: tracked, run: run)
        try await beginInput(run, op: step.op, located: located)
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
            // The mark follows the window the menu goes to now. `beginInput` is not repeated: the front app is already recorded.
            presenter.operating(windowID: keyWindow.windowID, caller: run.request.caller)
            result = try await invokeMenu(step, path: path, located: located, run: run)
        }
        return try await finishInput(step, index: index, tracked: tracked, element: PickyDeviceControlElement(row: -1, role: .window), outcome: ActionOutcome(result: result), run: run)
    }

    private func invokeMenu(_ step: PickyDeviceControlStep, path: [String], located: LocatedWindow, run: Run) async throws -> PickyCuaToolResult {
        try await dispatching(step, windowID: located.windowID) {
            try await call("invoke_menu", [
                "pid": .number(Double(located.pid)), "window_id": .number(Double(located.windowID)), "path": .array(path.map(JSONValue.string)),
            ], run: run)
        }
    }

    // MARK: - Open and confirm

    private func executeOpen(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let bundleID = step.app else { throw StepStop.refused(.correctRequest, "open needs an app.") }
        try checkNotBlocked(bundleID, run: run)
        let result = try await call("launch_app", ["bundle_id": .string(bundleID)], run: run)
        var out = base(step, index)
        if result.isError, result.string("error") == "LAUNCH_HELPER_FAILED" {
            // Since Cua 0.74.1 (trycua/cua#9300) the launch is made by a short-lived copy of the engine's own executable,
            // so the app never inherits the engine's environment. When that copy does not start or answer, nothing was
            // asked of macOS; retrying meets the same engine, so the user opens the app.
            out = refused(out, by: result)
            out.next = .needsTakeover
            out.detail = "Nothing was launched: Picky's device control engine could not start its launcher. Ask the user to open \(displayName(forBundleID: bundleID)), then take a snapshot."
            return out
        }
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

    // MARK: - Choosing files

    /// Chooses files in the app's Open panel and presses Open (design 8.13). A sandboxed app's panel takes neither keys nor
    /// clicks sent to the app, so the panel is walked through accessibility instead: a sidebar place, folders, files.
    private func executeChooseFile(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let app = step.app, let files = step.files, !files.isEmpty else { throw StepStop.refused(.correctRequest, "choose_file needs an app and files.") }
        if let refusal = PickyDeviceControlSafetyPolicy.uploadRefusal(files) { throw StepStop.refused(.blockedTarget, refusal) }
        let paths = files.map { ($0 as NSString).standardizingPath }
        guard Set(paths.map { ($0 as NSString).deletingLastPathComponent }).count == 1 else {
            throw StepStop.refused(.correctRequest, "choose_file takes files from one folder. Use one step per folder.")
        }
        let (located, siblings) = try await locateWithSiblings(app: app, window: step.window, run: run)
        let tracked = try await readWindow(located, run: run, settle: false)
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        // A named window narrows the walk to a panel on it; without its position no panel can be told to be on it.
        let namedFrame = step.window == nil ? nil : windowFrame(of: tracked)
        if step.window != nil, namedFrame == nil {
            throw StepStop.refused(.observeBeforeRetry, "Picky could not read where window \(located.windowID) is, so it cannot tell which Open panel is on it. Nothing was chosen; snapshot the app and try again.")
        }
        try await approachMascot(element: nil, window: tracked, run: run)
        try await beginInput(run, op: step.op, located: located)
        let panelWait = TimeInterval(step.timeoutMs ?? configuration.defaultTargetTimeoutMs) / 1000
        // The walk runs off the main actor for seconds and sends several inputs; the user taking over the target meanwhile
        // (seen here, on the main actor) stops it before its next one, as a cancel does.
        let stopFlag = openPanelCancel
        let watcher = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if self.cancelRequested || self.intervention.interruption != nil { stopFlag.raise(); return }
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
        defer { watcher.cancel() }
        let outcome = await chooseInOpenPanel(.init(
            pids: Array(Set(siblings.map(\.pid))), window: namedFrame, files: paths, panelWait: panelWait,
            budget: max(1, run.deadline - now()), cancel: openPanelCancel
        ))
        let shownApp = displayName(forBundleID: app)
        let names = paths.map { ($0 as NSString).lastPathComponent }.joined(separator: ", ")
        switch outcome {
        case .chosen:
            let confirmed = PickyCuaToolResult(isError: false, text: "", structured: ["effect": .string("confirmed")])
            return try await finishInput(
                step, index: index, tracked: tracked, element: PickyDeviceControlElement(row: -1, role: .window),
                outcome: ActionOutcome(result: confirmed, note: "Chose \(names) and pressed Open."), run: run
            )
        case .cancelled:
            throw interruptionStop(run) ?? StepStop.refused(.cancelled, "The run was cancelled.")
        case .noPanel:
            let place = step.window == nil ? shownApp : "\(shownApp) on window \(located.windowID)"
            throw StepStop.refused(.observeBeforeRetry, "No Open panel is open in \(place). Open it first with the app's own control (an attach button and its File item, or File > Open…), then choose_file.", snapshot: render(tracked, query: nil, max: nil))
        case .severalPanels:
            throw StepStop.refused(.correctRequest, "More than one Open panel is open in \(shownApp). Name the window whose panel to use with window (its id from a snapshot).")
        case .noStartingPlace:
            throw StepStop.refused(.correctRequest, "The Open panel's sidebar shows no place that holds \(names): it starts from the startup disk, the home folder, Desktop, Documents, Downloads, or Applications.")
        case .missing(let name, let folder):
            throw StepStop.refused(.observeBeforeRetry, "The Open panel does not list \"\(name)\" in \(folder): it is hidden or not there. The panel is still open.")
        case .stillLoading(let folder):
            throw StepStop.refused(.observeBeforeRetry, "The Open panel had not listed anything in \(folder) yet (still loading, or empty). Nothing was opened and the panel is still open: run choose_file again.")
        case .ambiguous(let name, let folder):
            throw StepStop.refused(.needsTakeover, "More than one item in \(folder) shows as \"\(name)\" in the Open panel (Finder hides some extensions), so Picky chose none. Ask the user to choose it in the panel, which is still open.")
        case .selectionNotApplied:
            throw StepStop.refused(.observeBeforeRetry, "The Open panel did not take the selection, so Picky did not press Open. The panel is still open: run choose_file again, or ask the user to choose the file.")
        case .notAccepted:
            throw StepStop.refused(.correctRequest, "\(shownApp) does not take \(names) here: the Open panel greys it out or keeps Open disabled. The panel is still open.")
        case .unsupportedView:
            throw StepStop.refused(.observeBeforeRetry, "The Open panel shows files in a view Picky cannot walk, and it could not be switched to columns. The panel is still open.")
        case .stillOpen:
            throw StepStop(effect: .partial, evidence: .deliveryAccepted, retrySafe: false, next: .observeBeforeRetry, detail: "\(names) was chosen and Open pressed, but the panel is still open.", dispatched: true)
        }
    }

    private func refused(_ out: PickyDeviceControlStepResult, by result: PickyCuaToolResult) -> PickyDeviceControlStepResult {
        var out = out
        out.effect = .refused
        out.evidence = .requestRefused
        out.next = PickyDeviceControlGrading.next(forEngineCode: result.code)
        out.detail = PickyDeviceControlEngineWording.detail(result.message, code: result.code)
        return out
    }

    private func executeConfirm(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        switch await askUser(run, label: step.label ?? "") {
        case .allowed: break
        case .declined: throw approvalStop(run, "The user did not confirm this step.")
        case .outOfTime: throw approvalStop(run, Self.approvalOutOfTimeDetail)
        }
        var result = base(step, index)
        result.effect = .confirmed
        result.detail = "The user confirmed."
        return result
    }

    // MARK: - Authorizing another surface, scrolling

    /// The settings and block-list check for an action `picky chrome` takes (design 8.10). The turned-off setting and the
    /// block lists were applied before this step ran; with files, the upload path policy applies here. It asks nothing:
    /// Picky no longer asks before acting, so a step that gets this far is allowed.
    private func executeAuthorize(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        if let (next, detail) = Self.authorizeRefusal(step) { throw StepStop.refused(next, detail) }
        return surfaceCheckResult(step, index: index, caller: run.request.caller)
    }

    /// Moves the view. A target scrolls the area under it (a wheel at that element);
    /// without one, the window scrolls by pages.
    private func executeScroll(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let direction = step.direction else { throw StepStop.refused(.correctRequest, "scroll needs a direction: up, down, left, or right.") }
        let amount = max(1, min(step.amount ?? 3, 20))
        let tracked: TrackedWindow
        var element: PickyDeviceControlElement?
        if let target = step.target {
            (tracked, element) = try await resolve(target, timeoutMs: nil, run: run, includesText: true)
        } else {
            guard let app = step.app else { throw StepStop.refused(.correctRequest, "scroll needs a target or an app.") }
            tracked = try await readWindow(try await locate(app: app, window: step.window, run: run), run: run, settle: false)
        }
        var args: [String: JSONValue] = [
            "pid": .number(Double(tracked.located.pid)), "window_id": .number(Double(tracked.located.windowID)),
            "direction": .string(direction.rawValue), "amount": .number(Double(amount)),
        ]
        if let element { args["element_token"] = token(tracked, element) } else { args["by"] = .string("page") }
        try await beginInput(run, op: step.op, located: tracked.located)
        let outcome = ActionOutcome(result: try await dispatching(step, windowID: tracked.located.windowID) { try await call("scroll", args, run: run) })
        return try await finishInput(step, index: index, tracked: tracked, element: element ?? PickyDeviceControlElement(row: -1, role: .window), outcome: outcome, run: run)
    }

    // MARK: - Position fallback

    /// A mouse event at a position: the fallback for what accessibility cannot reach (a popup missing from the tree, a
    /// control that ignores an accessibility press). Same gates as every input. The engine sends it to the window in the
    /// background through a picture it takes right before, so the user's pointer never moves.
    private func executePointer(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        // The engine moves a pointer only on its own overlay, which Picky turns off: refused before anything is read.
        if step.gesture == .hover { throw StepStop.refused(.correctRequest, PickyDeviceControlEngineWording.hoverUnavailable) }
        let tracked: TrackedWindow
        var element: PickyDeviceControlElement?
        if let target = step.target {
            (tracked, element) = try await resolve(target, timeoutMs: nil, run: run)
        } else {
            guard let app = step.app else { throw StepStop.refused(.correctRequest, "pointer needs a target or an app.") }
            tracked = try await readWindow(try await locate(app: app, window: step.window, run: run), run: run, settle: false)
            if let seen = seenWindowSizes[tracked.located.windowID], let current = windowFrame(of: tracked)?.size,
               abs(current.width - seen.width) > PickyDeviceControlPointer.sizeTolerance || abs(current.height - seen.height) > PickyDeviceControlPointer.sizeTolerance {
                // Not marked as seen: a position read off a picture stays stale until the caller takes a new look.
                throw StepStop.refused(
                    .observeBeforeRetry, "The window changed size since you looked at it. Take a new screenshot or snapshot --frames before clicking a position.",
                    snapshot: render(tracked, query: nil, max: nil, frames: true)
                )
            }
        }
        let window = windowFrame(of: tracked)
        let point: CGPoint
        switch PickyDeviceControlPointer.placement(x: step.x, y: step.y, element: element?.frame, hasElement: element != nil, window: window) {
        case .point(let found): point = found
        case .refused(let detail): throw StepStop.refused(.correctRequest, detail, snapshot: render(tracked, query: nil, max: nil, frames: true))
        }
        guard let window else { throw StepStop.refused(.correctRequest, "The window's position is not known.") }
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        let spot = CGRect(x: window.minX + point.x - 12, y: window.minY + point.y - 12, width: 24, height: 24)
        try await approachMascot(element: element?.frame ?? spot, window: tracked, run: run)

        // A cancelled capture may still be written after this step ends; the folder is emptied when the run ends.
        let scratch = PickyDeviceControlPointer.newScreenshotPath(in: pointerScratchDirectory, windowID: tracked.located.windowID)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let capture = try await captureWindow(tracked.located, size: window, file: scratch, run: run)
        defer { if let saved = capture.filePath, saved != scratch.path { try? FileManager.default.removeItem(atPath: saved) } }
        guard let pixel = PickyDeviceControlPointer.pixel(for: point, treeWindowSize: window.size, capture: capture) else {
            throw StepStop.refused(.observeBeforeRetry, "The window changed size since it was read. Take a new snapshot.")
        }
        if let stop = interruptionStop(run), stop.next != .observeBeforeRetry { throw stop }
        let gesture = step.gesture ?? .click
        var args: [String: JSONValue] = [
            "pid": .number(Double(tracked.located.pid)), "window_id": .number(Double(tracked.located.windowID)), "x": .number(pixel.x), "y": .number(pixel.y),
        ]
        if let captureID = capture.captureID { args["capture_id"] = .string(captureID) }
        if gesture == .doubleClick { args["count"] = .number(2) }
        if gesture == .rightClick { args["button"] = .string("right") }
        try await beginInput(run, op: step.op, located: tracked.located)
        let result = try await dispatching(step, windowID: tracked.located.windowID) { try await call("click", args, run: run) }
        let note = "\(Self.pointerVerb(gesture)) at \(Int(point.x)),\(Int(point.y)) in window \(tracked.located.windowID)."
        return try await finishInput(
            step, index: index, tracked: tracked, element: element ?? PickyDeviceControlElement(row: -1, role: .window),
            outcome: ActionOutcome(result: result, note: note), run: run
        )
    }

    /// Where pointer steps keep their capture for the moment of a click. Emptied when each run starts and ends.
    private var pointerScratchDirectory: URL { configuration.screenshotDirectory.appendingPathComponent("pointer", isDirectory: true) }

    private static func pointerVerb(_ gesture: PickyDeviceControlPointerGesture) -> String {
        switch gesture {
        case .click: "Clicked"
        case .doubleClick: "Double-clicked"
        case .rightClick: "Right-clicked"
        case .hover: "Hovered" // Refused before this point.
        }
    }

    /// Saves a picture of the window, for what the accessibility tree does not show. One pixel is one window point
    /// when the window's size is known, so a position read from the picture is a `pointer` position as it is.
    private func executeScreenshot(_ step: PickyDeviceControlStep, index: Int, run: Run) async throws -> PickyDeviceControlStepResult {
        guard let app = step.app else { throw StepStop.refused(.correctRequest, "screenshot needs an app.") }
        let located = try await locate(app: app, window: step.window, run: run)
        let file = PickyDeviceControlPointer.newScreenshotPath(in: configuration.screenshotDirectory, windowID: located.windowID)
        let capture = try await captureWindow(located, size: located.frame, file: file, run: run)
        let saved = capture.filePath ?? file.path
        guard FileManager.default.fileExists(atPath: saved) else { throw StepStop.refused(.needsPermission, Self.noCaptureDetail) }
        seenWindowSizes[located.windowID] = capture.windowFrame.size
        var result = base(step, index)
        result.imagePath = saved
        result.detail = PickyDeviceControlPointer.screenshotDetail(capture, windowID: located.windowID)
        return result
    }

    private static let noCaptureDetail = "The engine returned no picture of the window. Picky may need Screen Recording access (System Settings > Privacy & Security > Screen Recording), or the window is minimized or on another Space."

    /// A picture of the window taken by the engine for this run's session, written to `file`. A pixel input needs one
    /// (the engine maps pixels through it). It leaves the window's refs valid: no tree is read.
    private func captureWindow(_ located: LocatedWindow, size: CGRect?, file: URL, run: Run) async throws -> PickyCuaWindowCapture {
        var args: [String: JSONValue] = [
            "pid": .number(Double(located.pid)), "window_id": .number(Double(located.windowID)),
            "include_accessibility_tree": .bool(false), "screenshot_out_file": .string(file.path),
        ]
        if let dimension = PickyDeviceControlPointer.imageDimension(for: size) { args["max_image_dimension"] = .number(Double(dimension)) }
        let result = try await call("get_window_state", args, run: run)
        if result.isError {
            throw StepStop.refused(PickyDeviceControlGrading.next(forEngineCode: result.code), PickyDeviceControlEngineWording.detail(result.message, code: result.code))
        }
        guard let capture = PickyDeviceControlPointer.capture(from: result) else { throw StepStop.refused(.needsPermission, Self.noCaptureDetail) }
        return capture
    }
}
