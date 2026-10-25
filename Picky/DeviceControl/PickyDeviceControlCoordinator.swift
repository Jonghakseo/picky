//
//  PickyDeviceControlCoordinator.swift
//  Picky
//
//  Composition root for device control in the app: the engine process, the executor, and the
//  approval, presentation, and intervention pieces it needs. The router hands requests to
//  `handle`; the coordinator never talks to agentd itself.
//

import AppKit
import Foundation

@MainActor
final class PickyDeviceControlCoordinator {
    let process: PickyCuaDriverProcess
    let executor: PickyDeviceControlExecutor
    private let approvalPresenter: PickyDeviceControlApprovalPresenter
    /// "Allow for this task" answers live here, so they outlast one executor run and vanish with the app.
    private let grants = PickyDeviceControlTaskGrants()

    init(
        activity: PickyMainAgentActivityStore,
        mascot: PickyDeviceControlMascotBridge? = nil,
        questionPanel: @escaping () -> PickyMainQuestionPanelManager?,
        isGuideActive: @escaping () -> Bool = { false },
        userSettings: PickyDeviceControlSettingsAccess = .standard,
        mainAgentName: @escaping () -> String = { PickyMainAgentNamePolicy.defaultName },
        mainQuestions: PickyDeviceControlMainQuestionAsking? = nil,
        process: PickyCuaDriverProcess? = nil
    ) {
        let process = process ?? PickyCuaDriverProcess()
        self.process = process
        let approval = PickyDeviceControlApprovalPresenter(panel: questionPanel, mainQuestions: mainQuestions)
        approvalPresenter = approval
        executor = PickyDeviceControlExecutor(
            engine: process,
            approver: approval,
            presenter: PickyDeviceControlPresenter(activity: activity, mascot: mascot ?? PickyDeviceControlMascotBridge()),
            intervention: PickyDeviceControlInterventionMonitor(),
            isEngineAvailable: { [process] in process.isEngineAvailable },
            frontmostBundleID: { NSWorkspace.shared.frontmostApplication?.bundleIdentifier },
            isGuideActive: isGuideActive,
            userSettings: userSettings,
            grants: grants,
            mainAgentName: mainAgentName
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

    /// The user's own stop (the main cancel pill, esc twice): whatever run is active ends.
    func cancelActiveRun() {
        executor.cancel()
    }

    func stopForTermination() {
        executor.cancel()
        process.stopForTermination()
    }
}
