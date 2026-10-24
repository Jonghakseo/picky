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

    init(
        activity: PickyMainAgentActivityStore,
        questionPanel: @escaping () -> PickyMainQuestionPanelManager?,
        process: PickyCuaDriverProcess? = nil
    ) {
        let process = process ?? PickyCuaDriverProcess()
        self.process = process
        let approval = PickyDeviceControlApprovalPresenter(panel: questionPanel)
        approvalPresenter = approval
        executor = PickyDeviceControlExecutor(
            engine: process,
            approver: approval,
            presenter: PickyDeviceControlPresenter(activity: activity),
            intervention: PickyDeviceControlInterventionMonitor(),
            isEngineAvailable: { [process] in process.isEngineAvailable },
            frontmostBundleID: { NSWorkspace.shared.frontmostApplication?.bundleIdentifier }
        )
    }

    /// One run at a time app-wide in this step; the executor answers a second request with `window_busy`.
    func handle(_ event: PickyDeviceControlRequestedEvent) async -> PickyDeviceControlRunResult {
        await executor.run(event.request)
    }

    func stopForTermination() {
        executor.cancel()
        process.stopForTermination()
    }
}
