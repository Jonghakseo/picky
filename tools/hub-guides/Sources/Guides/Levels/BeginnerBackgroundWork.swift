// background-work: multi-step work the main agent runs in the background, shown as blocks in Hub > Conversation.
// The page is the production Hub root with the fixture's conversation; only the work's state changes per step.
// `PickyProjectionEventFixtures` (PickyTests) builds the session snapshot the handed-off Pickle's card reads.
import AppKit
import SwiftUI
@testable import Picky

extension BeginnerGuides {
    static var backgroundWorkGuide: GuideDefinition {
        GuideDefinition(
            id: "background-work",
            steps: [
                .init(clip: workRunning),
                .init(clip: workQuestion),
                .init(clip: workHandedOff),
            ]
        )
    }

    // MARK: Layers

    /// Renders the Conversation page in three states from a Hub fixture of its own, so the shared one stays as other
    /// guides expect it.
    static func renderBackgroundWorkLayers() throws {
        let hub = try StageHubFixture()
        defer { hub.removeTemporaryState() }
        hub.dependencies.permissions.refresh()
        let manager = hub.dependencies.companionManager
        // The report request and what follows it; the earlier exchange is dropped so the page needs no scrolling.
        let messages = Array(manager.mainConversation.messages.dropFirst(2))
        // The fixture's own state: the work stopped before a product code change, and Picky asks about a Pickle.
        let asked = manager.mainTasks.snapshot
        guard messages.count == 3, let work = asked.tasks.first, let question = asked.decisions.first else {
            throw StageError.bitmap("hub conversation fixture no longer has the report work and its Pickle question")
        }

        func task(status: PickyMainTaskStatus, startedAt: Date?, report: PickyMainTaskReport?, handoff: PickyMainTaskHandoff?,
                  canStop: Bool) -> PickyMainTask {
            PickyMainTask(id: work.id, revision: work.revision, title: work.title, status: status, cwd: work.cwd, readonly: work.readonly,
                          instructions: work.instructions, createdAt: work.createdAt, updatedAt: work.updatedAt,
                          revisionStartedAt: startedAt, tier: work.tier, report: report, error: nil, cleanup: nil, decisionId: nil,
                          handoff: handoff, canStop: canStop, canResume: false)
        }

        // 1. Just asked: Picky said it started, and the work runs. The clock counts from the real time, so start it a little ago.
        manager.mainConversation.replaceMessages(Array(messages.prefix(2)))
        manager.mainTasks.apply(PickyMainTasksSnapshot(
            tasks: [task(status: .running, startedAt: Date().addingTimeInterval(-95), report: nil, handoff: nil, canStop: true)],
            decisions: []))
        try renderConversationWindow("bw-running", hub: hub)

        // 2. The question.
        manager.mainConversation.replaceMessages(messages)
        manager.mainTasks.apply(asked)
        try renderConversationWindow("bw-asked", hub: hub)

        // 3. Handed to a Pickle: the question becomes that Pickle's live card, which reads the session list.
        let pickleID = "pickle-discount-fix"
        let pickle = PickyAgentSession(
            id: pickleID, title: question.title, status: .running, cwd: question.cwd ?? work.cwd,
            createdAt: question.updatedAt, updatedAt: question.updatedAt.addingTimeInterval(30),
            lastSummary: tr("pricing.py의 할인 계산 수정 중", "Fixing the discount math in pricing.py"),
            logs: [], tools: [], artifacts: [], changedFiles: [])
        hub.dependencies.sessionListViewModel.apply(.protocolEvent(PickyProjectionEventFixtures().snapshotEnvelope(session: pickle)))
        manager.mainTasks.apply(PickyMainTasksSnapshot(
            tasks: [task(status: .blocked, startedAt: work.revisionStartedAt, report: work.report,
                         handoff: PickyMainTaskHandoff(decisionId: question.id, pickleSessionId: pickleID), canStop: false)],
            decisions: [PickyMainDelegationDecision(
                id: question.id, state: .pickle, title: question.title, instructions: question.instructions, cwd: question.cwd,
                question: question.question, createdAt: question.createdAt, updatedAt: question.updatedAt,
                fromTaskId: question.fromTaskId, taskId: nil,
                pickle: PickyMainDelegationPickle(state: .created, sessionId: pickleID, error: nil))]))
        try renderConversationWindow("bw-handed", hub: hub)
    }

    private static func renderConversationWindow(_ name: String, hub: StageHubFixture) throws {
        try StageShellCommandMask.run {
            try StageLayers.renderHub("\(name)-raw", hub: hub, page: .conversation)
            try StageLayers.renderFixture(name, size: StarterGuides.hubWindowFrameSize) { StageHubWindow(raw: "\(name)-raw") }
        }
    }

    // MARK: Clips

    private static var hub: CGPoint { StarterGuides.hubOrigin }
    /// The window from 16 pt below its top down to 12 pt above its bottom edge, so the composer shows (zoom 1.3 at 720 pt).
    private static var workCamera: Camera {
        let shown = PickyHubTheme.Layout.defaultWindowSize.height - 28
        return Camera(zoom: DesktopState.size.height / shown, focus: CGPoint(x: hub.x + 510, y: hub.y + 16 + shown / 2))
    }
    /// Controls inside the Hub window (window points), found by looking at the rendered layers.
    private static var stopButton: CGPoint { CGPoint(x: hub.x + 269, y: hub.y + 314) }
    private static var handToPickle: CGPoint { CGPoint(x: hub.x + 705, y: hub.y + 480) }
    /// Open Pickle, right of its label so the label stays readable; the English note above it wraps to two lines.
    private static var openPickle: CGPoint { CGPoint(x: hub.x + (StageLang.isEnglish ? 350 : 345), y: hub.y + (StageLang.isEnglish ? 520 : 482)) }

    private static func hubWindow(_ name: String, opacity: Double = 1) -> StageOverlay {
        StarterGuides.overlay(name, at: StarterGuides.hubWindowOrigin, opacity: opacity)
    }

    /// The work block right after the request, with its clock and Stop.
    static let workRunning = GuideClip.still {
        var s = DesktopState()
        s.mascot = nil
        s.cursor = CGPoint(x: stopButton.x + 6, y: stopButton.y + 4)
        s.belowHUD = [hubWindow("bw-running")]
        return GuideFrame(desktop: s, camera: workCamera)
    }

    /// Picky asks before product code changes; the pointer picks Hand to Pickle.
    static let workQuestion = GuideClip(duration: 5.0) { t in
        var s = DesktopState()
        s.mascot = nil
        s.cursor = pointerPath(t, from: CGPoint(x: handToPickle.x - 60, y: handToPickle.y + 130), to: handToPickle, start: 1.2, duration: 0.9)
        ripple(&s, t, at: 2.6, handToPickle)
        s.belowHUD = [hubWindow("bw-asked"), hubWindow("bw-handed", opacity: easeOut(prog(t, 2.8, 0.3)))]
        return GuideFrame(desktop: s, camera: workCamera)
    }

    /// After the hand-off: the question is one line with Open Pickle.
    static let workHandedOff = GuideClip.still {
        var s = DesktopState()
        s.mascot = nil
        s.cursor = openPickle
        s.belowHUD = [hubWindow("bw-handed")]
        return GuideFrame(desktop: s, camera: workCamera)
    }
}
