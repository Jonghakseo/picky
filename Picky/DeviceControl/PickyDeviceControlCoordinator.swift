//
//  PickyDeviceControlCoordinator.swift
//  Picky
//
//  Composition root for device control in the app: the engine process, the executor, and the
//  `confirm` question, presentation, and intervention pieces it needs. The router hands requests to
//  `handle`; the coordinator never talks to agentd itself.
//

import AppKit
import Foundation

@MainActor
final class PickyDeviceControlCoordinator {
    let process: PickyCuaDriverProcess
    let executor: PickyDeviceControlExecutor
    private let approvalPresenter: PickyDeviceControlApprovalPresenter

    init(
        activity: PickyMainAgentActivityStore,
        mascot: PickyDeviceControlMascotBridge? = nil,
        questionPanel: @escaping () -> PickyMainQuestionPanelManager?,
        isGuideActive: @escaping () -> Bool = { false },
        userSettings: PickyDeviceControlSettingsAccess = .standard,
        mainQuestions: PickyDeviceControlMainQuestionAsking? = nil,
        mainAgentName: @escaping @MainActor () -> String = { PickyMainAgentNamePolicy.defaultName },
        pickleTitle: @escaping @MainActor (String) -> String? = { _ in nil },
        consentWatcher: PickyChromeConsentWatching? = nil,
        process: PickyCuaDriverProcess? = nil,
        // The app's one record of Picky's own input, which the phone push rule reads too (`PickyRemoteMacPresence`).
        userActivity: PickyMacUserActivity = .shared
    ) {
        let process = process ?? PickyCuaDriverProcess()
        self.process = process
        let approval = PickyDeviceControlApprovalPresenter(panel: questionPanel, mainQuestions: mainQuestions)
        approvalPresenter = approval
        executor = PickyDeviceControlExecutor(
            engine: process,
            approver: approval,
            presenter: PickyDeviceControlPresenter(
                activity: activity,
                mascot: mascot ?? PickyDeviceControlMascotBridge(),
                indicator: PickyDeviceControlWindowIndicatorController(),
                mainAgentName: mainAgentName,
                pickleTitle: pickleTitle,
                environment: PickyDeviceControlPresenterEnvironment(pacing: { userSettings.read().actionSpeed.pacing })
            ),
            intervention: PickyDeviceControlInterventionMonitor(),
            consentWatcher: consentWatcher,
            isEngineAvailable: { [process] in process.isEngineAvailable },
            isGuideActive: isGuideActive,
            userSettings: userSettings,
            userActivity: userActivity
        )
    }

    /// The request whose run is active now.
    private var activeRequestID: String?
    /// Cancels that arrived before their request began (both events can land in one main-actor turn).
    private var cancelledBeforeStart: [String] = []

    /// One run at a time app-wide in this step; the executor answers a second request with `window_busy`.
    func handle(_ event: PickyDeviceControlRequestedEvent) async -> PickyDeviceControlRunResult {
        if let early = cancelledBeforeStart.firstIndex(of: event.requestId) {
            cancelledBeforeStart.remove(at: early)
            return .refused(next: .cancelled, detail: "The run was cancelled before it started.")
        }
        // A request refused as busy must not take over the active run's identity.
        let owns = !executor.isBusy
        if owns { activeRequestID = event.requestId }
        defer { if owns { activeRequestID = nil } }
        return await executor.run(event.request)
    }

    /// The daemon stopped waiting for this run (`deviceControlCancelled`).
    func cancel(requestID: String) {
        if requestID == activeRequestID {
            executor.cancel()
        } else if activeRequestID == nil {
            cancelledBeforeStart.append(requestID)
            if cancelledBeforeStart.count > 8 { cancelledBeforeStart.removeFirst() }
        }
    }

    func handle(_ signal: PickyDeviceControlSignal) {
        switch signal {
        case .cancelled(let requestID): cancel(requestID: requestID)
        // The caller's turn ended: the window it operated stops waiting for its next run.
        case .turnEnded(let sessionID): executor.callerTurnEnded(sessionID: sessionID)
        }
    }

    /// The user's own stop (the main cancel pill, esc twice): whatever run is active ends.
    func cancelActiveRun() {
        executor.cancel()
    }

    func stopForTermination() {
        executor.cancel()
        process.stopForTermination()
    }
}
