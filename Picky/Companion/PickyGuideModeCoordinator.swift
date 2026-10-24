//
//  PickyGuideModeCoordinator.swift
//  Picky
//
//  Guide mode (docs/device-control-design.md 4.9 and 8.1): connects the guide session's
//  decisions to the overlay and to the main agent. It is a separate owner so that
//  CompanionManager only forwards the few signals the guide needs.
//

import Foundation
import OSLog

@MainActor
final class PickyGuideModeCoordinator {
    /// Whether a finished guide step sends its follow-up turn to the main agent.
    ///
    /// The turn carries the English instruction as `transcript` for the model and a short
    /// localized line (`displayTranscript`, e.g. "안내 2단계 완료") that agentd stores as the
    /// user bubble, so the instruction never shows in the conversation.
    static let followUpSubmissionEnabled = true

    /// Pause between the user's click and the new capture, so the screenshot shows what the
    /// click did (an opened menu, a sheet) rather than the screen as it was.
    static let followUpCaptureSettleDelay: TimeInterval = 0.7

    /// How long after the follow-up turn settles a reply without a ring counts as "done".
    /// The wait lets a ring still held back by narration appear first.
    static let answeredWithoutTargetGrace: TimeInterval = 2

    let session = PickyGuideSessionController()
    weak var manager: CompanionManager?

    private var latestTranscript: String?
    private var followUpContextID: String?
    private var followUpTask: Task<Void, Never>?

    init() {
        session.goalProvider = { [weak self] in self?.latestTranscript }
        session.onStepCompleted = { [weak self] completion in self?.stepCompleted(completion) }
        session.onEnded = { [weak self] reason in self?.ended(reason) }
    }

    /// The user request behind the newest main turn; a guide that starts now serves it. A turn the app
    /// raised itself (a guide step's follow-up, which carries a `displayTranscript`) is not a request.
    func noteMainContext(_ context: PickyContextPacket) {
        guard context.displayTranscript == nil else { return }
        latestTranscript = context.transcript
    }

    /// Whether a guide session is up (a ring is shown or a step's follow-up is pending).
    var isActive: Bool { session.machine.isActive }

    /// Whether a device control run is active. Guide mode never starts during one: both would act on the
    /// user's screen at once. Set by the app's composition root.
    var isDeviceControlActive: () -> Bool = { false }

    func observe(_ annotations: [PickyAgentAnnotation]) {
        if !session.machine.isActive, isDeviceControlActive(), annotations.contains(where: { $0.shape.isGuide }) {
            PickyLog.logger(.agentClient).debug("Guide target ignored: a device control run is active")
            return
        }
        session.observe(annotations: annotations)
    }

    func mainTurnCancelled() {
        session.mainTurnCancelled()
    }

    /// The model finished a turn. If it was our follow-up and brought no new ring, the goal is done.
    func mainTurnSettled(contextID: String) {
        guard contextID == followUpContextID else { return }
        followUpTask?.cancel()
        followUpTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(Self.answeredWithoutTargetGrace))
            guard !Task.isCancelled else { return }
            self?.session.modelAnsweredWithoutTarget()
        }
    }

    private func stepCompleted(_ completion: PickyGuideStepCompletion) {
        // The user did what the ring asked; take it down. The next ring, if any, is a new reply.
        clearDrawing()
        followUpTask?.cancel()
        followUpTask = Task { @MainActor [weak self] in
            await self?.submitFollowUp(completion)
        }
    }

    private func ended(_ reason: PickyGuideEndReason) {
        followUpTask?.cancel()
        followUpTask = nil
        followUpContextID = nil
        if reason.leavesDrawing { clearDrawing() }
    }

    /// Same teardown as an agent `clear` request: ring, scene monitor, and buddy flight.
    private func clearDrawing() {
        manager?.applyAnnotationOverlayRequest(PickyAnnotationOverlayRequest(
            id: "guide-\(UUID().uuidString)",
            mode: .clear,
            annotations: []
        ))
    }

    /// Captures a fresh screen and hands the main agent the next-step instruction. The capture
    /// ignores "limit automatic screenshot sharing" because the user started this guide.
    private func submitFollowUp(_ completion: PickyGuideStepCompletion) async {
        guard Self.followUpSubmissionEnabled, let manager else {
            PickyLog.logger(.agentClient).debug(
                "Guide step \(completion.stepNumber) done; follow-up submission is disabled"
            )
            return
        }
        try? await Task.sleep(for: .seconds(Self.followUpCaptureSettleDelay))
        guard !Task.isCancelled, session.machine.isActive else { return }
        do {
            guard let capture = try await manager.voiceContextCaptureCoordinator.captureContext(
                transcript: PickyGuideFollowUpComposer.instruction(for: completion),
                source: "text",
                bypassesScreenSendLimit: true
            ), !Task.isCancelled, session.machine.isActive else { return }
            let context = capture.contextPacket.withDisplayTranscript(
                PickyGuideFollowUpComposer.displayText(for: completion)
            )
            followUpContextID = context.id
            manager.beginMainTurnGeneration()
            _ = try await manager.submitToMainAgent(PickyAgentSubmission(
                transcript: context.transcript ?? "",
                context: context
            ))
        } catch {
            PickyLog.logger(.agentClient).debug(
                "Guide follow-up failed: \(error.localizedDescription, privacy: .public)"
            )
            session.reset()
        }
    }
}
