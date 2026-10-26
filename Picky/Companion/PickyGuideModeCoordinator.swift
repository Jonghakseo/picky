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

    /// Fixed pause before the follow-up capture when the screen cannot be sampled (no
    /// screenshot of the clicked display, or a capture error). Otherwise the capture waits
    /// for the screen to settle (`PickyGuideScreenSettleTracker`).
    static let followUpCaptureFallbackDelay: TimeInterval = 2.0

    /// How long after the follow-up turn settles a reply without a ring counts as "done".
    /// The wait lets a ring still held back by narration appear first.
    static let answeredWithoutTargetGrace: TimeInterval = 2
    /// `answeredWithoutTargetGrace` unless a test shortens it.
    var answeredWithoutTargetGrace = PickyGuideModeCoordinator.answeredWithoutTargetGrace

    let session = PickyGuideSessionController()
    /// The pill with Done and Stop guide, shown while a guide runs. Owned here so CompanionManager only
    /// forwards signals.
    private let pill = PickyGuideStepPillPanelManager()
    weak var manager: CompanionManager? {
        didSet { wireCancelPillPlacement() }
    }

    private var latestTranscript: String?
    private var followUpContextID: String?
    /// Whether the follow-up's reply carries a guide shape, so its end does not end the guide.
    private var followUpReplyHasGuideTarget = false
    private var followUpTask: Task<Void, Never>?
    /// Samples the clicked display while it settles. Separate from the annotation scene
    /// monitor's capturer so the two never share cached display state.
    private lazy var settleCapturer = PickyScreenCaptureAnnotationSceneCapturer()

    init() {
        session.goalProvider = { [weak self] in self?.latestTranscript }
        session.onStepCompleted = { [weak self] completion in self?.stepCompleted(completion) }
        session.onEnded = { [weak self] reason in self?.ended(reason) }
        session.onPhaseChanged = { [weak self] in self?.refreshPill() }
        session.ignoresClickIn = { [weak self] window in self?.pill.owns(window) ?? false }
        pill.onDone = { [weak self] in self?.session.userConfirmedDone() }
        pill.onStop = { [weak self] in self?.userStopped() }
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

    /// Stop guide. While the model is still choosing the next step its turn is stopped too, so a late
    /// reply cannot start a new guide the user just ended.
    private func userStopped() {
        let isWaitingForModel = session.machine.watchedTarget == nil && session.machine.isActive
        session.userStopped()
        guard isWaitingForModel, let manager else { return }
        Task { @MainActor in _ = await manager.cancelMainTurn(source: .stopButton) }
    }

    private func refreshPill() {
        pill.update(PickyGuidePillPresentation(machine: session.machine))
    }

    /// The pill takes the cancel pill's spot, so it steps below it while that pill is shown.
    private func wireCancelPillPlacement() {
        guard let cancelPill = manager?.mainCancelPillPanelManager else { return }
        pill.cancelPillContentFrame = { [weak cancelPill] in cancelPill?.visibleContentScreenFrame }
        cancelPill.onPresentationChanged = { [weak self] in self?.pill.repositionIfVisible() }
    }

    /// The agent events a guide follows: the follow-up turn's reply, its narration, and its end.
    func apply(_ event: PickyEvent) {
        switch event {
        case .quickReply(let reply): mainReplyReceived(reply)
        case .mainTurnSettled(let contextID, _): mainTurnSettled(contextID: contextID)
        case .mainVisualNarrationSegmentPrepared(let segment): noteSegmentPrepared(segment)
        default: break
        }
    }

    /// A visual narration segment of a main reply was prepared. A guide shape in our follow-up's
    /// reply means a ring is on its way, possibly only after earlier sentences are spoken, so that
    /// reply does not end the guide when it finishes.
    private func noteSegmentPrepared(_ segment: PickyVisualNarrationSegmentPreparedEvent) {
        guard segment.identity.contextId == followUpContextID,
              case .annotations(let request) = segment.visual,
              request.annotations.contains(where: { $0.shape.isGuide }) else { return }
        followUpReplyHasGuideTarget = true
    }

    /// A main reply arrived. agentd ends a turn that answered with its final `quickReply` and sends
    /// `mainTurnSettled` only for turns without text, so a follow-up the model answered in words
    /// ("you can see it here") ends here.
    private func mainReplyReceived(_ reply: PickyQuickReplyEvent) {
        guard reply.isFinal != false else { return }
        mainTurnSettled(contextID: reply.contextId)
    }

    /// The model finished a turn. If it was our follow-up and brought no new ring, the goal is done.
    private func mainTurnSettled(contextID: String) {
        guard contextID == followUpContextID, !followUpReplyHasGuideTarget else { return }
        followUpTask?.cancel()
        followUpTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(self?.answeredWithoutTargetGrace ?? Self.answeredWithoutTargetGrace))
            guard !Task.isCancelled else { return }
            self?.session.modelAnsweredWithoutTarget()
        }
    }

    private func stepCompleted(_ completion: PickyGuideStepCompletion) {
        // The user did what the ring asked; take it down, and the step's bubble and speech with it,
        // so nothing from the finished step lingers while the screen settles. The next ring, if any,
        // is a new reply.
        clearDrawing()
        manager?.interactionCoordinator.accept(.guideStepCompleted, correlation: PickyInteractionCorrelation(source: .system))
        followUpTask?.cancel()
        followUpTask = Task { @MainActor [weak self] in
            await self?.submitFollowUp(completion)
        }
    }

    /// The follow-up turn for a finished step is on its way; its reply decides whether the guide goes on.
    func followUpSent(contextID: String) {
        followUpContextID = contextID
        followUpReplyHasGuideTarget = false
    }

    private func ended(_ reason: PickyGuideEndReason) {
        followUpTask?.cancel()
        followUpTask = nil
        followUpContextID = nil
        followUpReplyHasGuideTarget = false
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
        await waitForScreenToSettle(on: Self.clickedDisplayScreenshot(manager.latestOverlayScreenshotsByID))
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
            followUpSent(contextID: context.id)
            Self.registerFollowUp(context, with: manager)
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

    /// Waits until the clicked display has reacted and stopped changing, between
    /// `PickyGuideScreenSettleTracker.minimumWait` and `.maximumWait`.
    private func waitForScreenToSettle(on screenshot: PickyScreenshotContext?) async {
        guard let screenshot, !PickyRuntimeEnvironment.isRunningUnitTests else {
            try? await Task.sleep(for: .seconds(Self.followUpCaptureFallbackDelay))
            return
        }
        let start = Date()
        defer { settleCapturer.reset() }
        do {
            let baseline = try await settleCapturer.currentFingerprint(for: screenshot)
            var previous = baseline
            var tracker = PickyGuideScreenSettleTracker()
            while !Task.isCancelled {
                try await Task.sleep(for: .seconds(PickyGuideScreenSettleTracker.sampleInterval))
                let current = try await settleCapturer.currentFingerprint(for: screenshot)
                let elapsed = Date().timeIntervalSince(start)
                if tracker.observe(
                    elapsed: elapsed,
                    fromBaseline: Self.metrics(baseline, current),
                    fromPrevious: Self.metrics(previous, current)
                ) {
                    PickyLog.logger(.agentClient).debug(
                        "Guide screen settled after \(elapsed, format: .fixed(precision: 2), privacy: .public)s changed=\(tracker.sawChange, privacy: .public)"
                    )
                    return
                }
                previous = current
            }
        } catch {
            let remaining = Self.followUpCaptureFallbackDelay - Date().timeIntervalSince(start)
            if remaining > 0 { try? await Task.sleep(for: .seconds(remaining)) }
        }
    }

    /// The display a guide step was clicked on: the cursor screen of the latest overlay context.
    private static func clickedDisplayScreenshot(_ screenshots: [String: PickyScreenshotContext]) -> PickyScreenshotContext? {
        screenshots.values.first(where: { $0.isCursorScreen == true }) ?? screenshots.values.first
    }

    /// Registers the follow-up with the interaction state machine before it is sent, so the
    /// cursor shows the loading state and the reply uses the cursor bubble and speech.
    private static func registerFollowUp(_ context: PickyContextPacket, with manager: CompanionManager) {
        manager.beginMainTurnGeneration()
        let inputID = UUID()
        manager.interactionCoordinator.accept(
            .guideContextCaptured(inputID: inputID, text: context.transcript ?? "", context: context),
            correlation: PickyInteractionCorrelation(inputID: inputID, contextID: context.id, source: .system)
        )
    }

    private static func metrics(
        _ baseline: PickyAnnotationSceneFingerprint,
        _ current: PickyAnnotationSceneFingerprint
    ) -> PickyAnnotationSceneDifferenceMetrics {
        switch PickyAnnotationSceneVisualPolicy.compare(baseline: baseline, current: current, normalizedRegions: []) {
        case .matching(let metrics), .mismatching(let metrics), .indeterminate(let metrics):
            metrics
        }
    }
}
