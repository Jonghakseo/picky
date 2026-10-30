//
//  PickyDeviceControlRunState.swift
//  Picky
//
//  The state one device control run carries between steps: the stop a step ends with, the windows it
//  located and read, its bound browser windows, and the run itself. Only `PickyDeviceControlExecutor`
//  creates or changes these; they live here so the executor file holds the step logic.
//

import CoreGraphics
import Foundation

/// A step that ends here, with the contract fields it ends with. Thrown from helpers and caught
/// by the run loop, which adds timing.
struct PickyDeviceControlStepStop: Error {
    var effect: PickyDeviceControlEffect = .refused
    var evidence: PickyDeviceControlEvidence? = .requestRefused
    var retrySafe = true
    var next: PickyDeviceControlNext?
    var detail: String?
    var snapshot: String?
    var dispatched = false
    /// The selector found nothing before its timeout; `optional` steps skip instead of stopping.
    var targetMissing = false

    static func refused(_ next: PickyDeviceControlNext, _ detail: String, snapshot: String? = nil, retrySafe: Bool = true) -> PickyDeviceControlStepStop {
        PickyDeviceControlStepStop(next: next, detail: detail, snapshot: snapshot).with { $0.retrySafe = retrySafe }
    }

    func with(_ change: (inout PickyDeviceControlStepStop) -> Void) -> PickyDeviceControlStepStop {
        var copy = self
        change(&copy)
        return copy
    }
}

struct PickyDeviceControlLocatedWindow {
    var pid: Int
    var windowID: Int
    var title: String
    var bundleID: String
    var route: PickyDeviceControlRoute
    var frame: CGRect?
    /// A window of the user's own Chromium browser, reached by attaching to its signed-in profile.
    var isUserBrowser = false
}

struct PickyDeviceControlTrackedWindow {
    var located: PickyDeviceControlLocatedWindow
    var snapshotID: String
    var elements: [PickyDeviceControlElement]
    var truncated: Bool
    /// Whole-tree text for change detection (accessibility route only).
    var contentSignature: String? = nil
    /// Unnumbered text rows; readable and waitable, never a target for input.
    var textRows: [PickyDeviceControlElement] = []
    /// `p<n>` for a browser read; the ref the engine wants is `p<n>:<row>`.
    var browserSnapshotNumber: Int?
    /// The page's address, for a browser read.
    var url: String? = nil
}

/// The window state an input step's grading re-read ended with, kept so a run that ends on that step can show it.
struct PickyDeviceControlLastInput {
    var index: Int
    var located: PickyDeviceControlLocatedWindow
    var after: PickyDeviceControlTrackedWindow?
}

/// One bound browser window. A Picky window is the isolated profile `open url` launches; a user window is
/// the user's own signed-in browser window. Both outlive the run that bound them (`browserIdleLifetime`).
struct PickyDeviceControlBrowserSession {
    enum Kind { case picky, user }
    var kind: Kind
    var label: String
    var pid: Int
    var windowID: Int
    var targetID: String
    var tabID: String
}

/// The front app recorded just before an input step was dispatched, when that step's target was not in front.
struct PickyDeviceControlPendingFront {
    var app: PickyDeviceControlFrontRestorePolicy.App
    var targetPIDs: Set<Int>
    var op: PickyDeviceControlOp
    /// `intervention.hardwareInputCount` at the dispatch.
    var inputCount: Int
}

/// State of one run.
final class PickyDeviceControlRun {
    let request: PickyDeviceControlRequest
    let nativeSession: String
    let browserSessionLabel: String
    /// The engine session the caller's windows of the user's own browser are bound in.
    let userBrowserLabel: String
    var startedUserBrowserSession = false
    /// User browser windows bound in this run, so each run reads the tab the user has in front now.
    var boundUserWindows: Set<Int> = []
    var deadline: TimeInterval
    var approved = false
    /// The user's settings as they were when the run began.
    let settings: PickyDeviceControlUserSettings
    /// What is left of the whole run's allowance for waiting on the user's answers.
    var approvalWaitRemaining = PickyDeviceControlApprovalRequest.runWaitBudget
    var snapshotRefs: [String] = []
    /// The latest input step that was sent and re-read (design 4.5: a run ends with the window it acted on).
    var lastInput: PickyDeviceControlLastInput?
    /// Time the current step spent waiting for the user's answer and for the mascot to arrive, for the step log.
    var stepApprovalWait: TimeInterval = 0
    var stepApproach: TimeInterval = 0
    /// The engine process this run started on. Nil until the run's first call answers.
    var engineGeneration: Int?
    /// The engine restarted under this run: nothing it learned from the old process is valid.
    var engineRestarted = false
    /// The user's front app that the latest input step may have pulled the target away from.
    var pendingFront: PickyDeviceControlPendingFront?

    init(request: PickyDeviceControlRequest, started: TimeInterval, settings: PickyDeviceControlUserSettings) {
        self.request = request
        self.settings = settings
        let id = request.caller.sessionId ?? "external"
        nativeSession = "picky-\(id)"
        browserSessionLabel = "picky-\(id)-browser"
        userBrowserLabel = "picky-\(id)-chrome"
        deadline = started + TimeInterval(request.limits.maxDurationMs) / 1000
    }
}
