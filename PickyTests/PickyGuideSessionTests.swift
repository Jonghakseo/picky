import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// Guide mode: the `target`/`hover` wire shapes and the pure session policy.
/// docs/device-control-design.md 4.9 and 8.1.
@MainActor
struct PickyGuideSessionTests {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private let rect = CGRect(x: 200, y: 263, width: 32, height: 12)

    // MARK: Wire and resolver

    @Test func decodesTargetAndHoverAnnotationsFromTheEvent() throws {
        let json = """
        {
          "id":"event-guide-001","protocolVersion":"2026-07-23","timestamp":"2026-07-19T00:00:00.000Z",
          "type":"annotationOverlayRequested",
          "request":{
            "id":"guide-001","mode":"replace","annotations":[
              {"id":"a1","shape":"target","x":200,"y":50,"w":64,"h":24,"label":"보내기","step":"2/3"},
              {"id":"a2","shape":"hover","x":0,"y":0,"w":10,"h":10}
            ],
            "screenBounds":{"x":100,"y":200,"width":200,"height":100},"screenshotSize":{"width":400,"height":200}
          }
        }
        """.data(using: .utf8)!

        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .annotationOverlayRequested(let request) = envelope.event else {
            Issue.record("Expected annotationOverlayRequested")
            return
        }
        #expect(request.annotations.map(\.shape) == [.target, .hover])
        #expect(request.annotations.first?.step == "2/3")

        // Resolved exactly like RECT: screenshot pixels to AppKit screen points.
        let resolved = try PickyAnnotationOverlayResolver.resolve(request)
        #expect(resolved.first?.rect == rect)
        #expect(resolved.first?.label == "보내기")
        #expect(resolved.first?.step == "2/3")
        #expect(resolved.first?.spotlight == false)
    }

    @Test func unknownShapesStillFailToDecode() {
        let json = #"{"id":"a1","shape":"circle","x":1,"y":1,"w":1,"h":1}"#.data(using: .utf8)!
        #expect(throws: DecodingError.self) {
            _ = try JSONDecoder().decode(PickyAnnotationOverlayAnnotation.self, from: json)
        }
    }

    @Test func guideShapesRefuseWhatTheTypeScriptSchemaRefuses() {
        func resolve(_ annotation: PickyAnnotationOverlayAnnotation) throws {
            _ = try PickyAnnotationOverlayResolver.resolve(PickyAnnotationOverlayRequest(
                id: "r", mode: .replace, annotations: [annotation], contextId: "c", contextGeneration: 0,
                screenBounds: PickyCGRect(x: 0, y: 0, width: 200, height: 100),
                screenshotSize: PickyPointerScreenshotSize(width: 200, height: 100)
            ))
        }
        let box = (x: 10.0, y: 10.0, w: 20.0, h: 20.0)
        #expect(throws: PickyAnnotationOverlayResolveError.self) {
            try resolve(.init(id: "t", shape: .target, x: box.x, y: box.y, w: box.w, h: box.h, text: "callout"))
        }
        #expect(throws: PickyAnnotationOverlayResolveError.self) {
            try resolve(.init(id: "t", shape: .hover, x: box.x, y: box.y, w: box.w, h: box.h, spotlight: true))
        }
        #expect(throws: PickyAnnotationOverlayResolveError.self) {
            try resolve(.init(id: "t", shape: .target, x: box.x, y: box.y, w: box.w, h: box.h, step: "two of three"))
        }
        #expect(throws: PickyAnnotationOverlayResolveError.self) {
            try resolve(.init(id: "r", shape: .rect, x: box.x, y: box.y, w: box.w, h: box.h, step: "2/3"))
        }
        #expect(throws: PickyAnnotationOverlayResolveError.self) {
            try resolve(.init(id: "t", shape: .target, x: box.x, y: nil, w: box.w, h: box.h))
        }
    }

    @Test func buddyRestsBesideTheRingAndInsideTheDisplay() throws {
        let display = CGRect(x: 0, y: 0, width: 1000, height: 700)
        let resolved = PickyAgentAnnotation(
            id: "a1", shape: .target, displayFrame: display,
            rect: CGRect(x: 400, y: 300, width: 64, height: 24), label: "보내기"
        )
        let pointer = try #require(PickyAnnotationPointerTarget.make(resolved))
        let ring = PickyGuideTargetGeometry.ringRect(for: resolved.rect!)
        #expect(!ring.contains(pointer.screenLocation))
        #expect(display.contains(pointer.screenLocation))

        let cornered = PickyAgentAnnotation(
            id: "a2", shape: .hover, displayFrame: display,
            rect: CGRect(x: 990, y: 0, width: 10, height: 10), label: nil
        )
        let edge = try #require(PickyAnnotationPointerTarget.make(cornered))
        #expect(display.contains(edge.screenLocation))
    }

    // MARK: Click targets

    private func clickTarget(label: String? = "보내기", rect: CGRect? = nil) -> PickyGuideTarget {
        PickyGuideTarget(annotationID: "a1", kind: .click, rect: rect ?? self.rect, label: label)
    }

    private func hoverTarget() -> PickyGuideTarget {
        PickyGuideTarget(annotationID: "h1", kind: .hover, rect: rect, label: "보기 메뉴")
    }

    private func started(_ target: PickyGuideTarget, goal: String? = "메일 보내기") -> PickyGuideSessionMachine {
        var machine = PickyGuideSessionMachine()
        #expect(machine.apply(.visibleTargetsChanged([target], goal: goal), now: t0) == .none)
        return machine
    }

    @Test func aClickInsideTheTargetCompletesTheStep() {
        var machine = started(clickTarget())
        let output = machine.apply(.leftMouseDown(CGPoint(x: rect.midX, y: rect.midY)), now: t0 + 3)

        #expect(output == .stepCompleted(PickyGuideStepCompletion(
            stepNumber: 1, kind: .click, completedLabel: "보내기", goal: "메일 보내기", completedLabels: ["보내기"]
        )))
        #expect(machine.watchedTarget == nil)
        #expect(machine.isActive)
    }

    @Test func aClickOnTheRingMarginCountsAndAMissedClickKeepsTheStepWaiting() {
        var onRing = started(clickTarget())
        let ringPoint = CGPoint(x: rect.maxX + 7, y: rect.minY - 7)
        if case .stepCompleted = onRing.apply(.leftMouseDown(ringPoint), now: t0) {} else {
            Issue.record("A click within the ring margin should complete the step")
        }

        // A near miss or a click in another window: the guide keeps waiting, and Stop guide is the way out.
        var missed = started(clickTarget())
        #expect(missed.apply(.leftMouseDown(CGPoint(x: rect.maxX + 40, y: rect.midY)), now: t0) == .none)
        #expect(missed.apply(.leftMouseDown(CGPoint(x: 5_000, y: 5_000)), now: t0 + 1) == .none)
        #expect(missed.isActive)
        #expect(missed.watchedTarget == clickTarget())
        if case .stepCompleted = missed.apply(.leftMouseDown(CGPoint(x: rect.midX, y: rect.midY)), now: t0 + 2) {} else {
            Issue.record("After missed clicks, a click on the ring should still complete the step")
        }
    }

    @Test func nothingHappeningForSixtySecondsEndsTheGuideQuietly() {
        var machine = started(clickTarget())
        #expect(machine.nextWakeup == t0 + 60)
        #expect(machine.apply(.tick, now: t0 + 59) == .none)
        #expect(machine.apply(.tick, now: t0 + 60) == .ended(.timedOut))
    }

    @Test func theTwelfthCompletedStepEndsInsteadOfAskingForMore() {
        var machine = started(clickTarget(label: "1"))
        for step in 1...11 {
            let click = machine.apply(.leftMouseDown(CGPoint(x: rect.midX, y: rect.midY)), now: t0 + Double(step))
            if case .stepCompleted(let completion) = click { #expect(completion.stepNumber == step) } else {
                Issue.record("Step \(step) should have completed")
            }
            // The model answers with the next ring.
            let next = PickyGuideTarget(annotationID: "n\(step)", kind: .click, rect: rect, label: "\(step + 1)")
            _ = machine.apply(.visibleTargetsChanged([], goal: nil), now: t0 + Double(step))
            _ = machine.apply(.visibleTargetsChanged([next], goal: nil), now: t0 + Double(step))
        }
        let last = machine.apply(.leftMouseDown(CGPoint(x: rect.midX, y: rect.midY)), now: t0 + 12)
        #expect(last == .ended(.stepLimit))
    }

    @Test func clearingTheDrawingWhileWaitingEndsTheGuideWithoutTearingDownAgain() {
        var machine = started(clickTarget())
        let output = machine.apply(.visibleTargetsChanged([], goal: nil), now: t0 + 2)

        #expect(output == .ended(.sceneCleared))
        #expect(PickyGuideEndReason.sceneCleared.leavesDrawing == false)
        #expect(PickyGuideEndReason.userStopped.leavesDrawing)
    }

    @Test func cancellingTheMainTurnEndsAnActiveGuideOnly() {
        var idle = PickyGuideSessionMachine()
        #expect(idle.apply(.mainCancelled, now: t0) == .none)

        var machine = started(clickTarget())
        #expect(machine.apply(.mainCancelled, now: t0) == .ended(.cancelled))
    }

    // MARK: Between steps

    @Test func theFinishedRingStillOnScreenIsNotTakenForTheNextStep() {
        var machine = started(clickTarget())
        _ = machine.apply(.leftMouseDown(CGPoint(x: rect.midX, y: rect.midY)), now: t0 + 1)

        // The old ring is still projected while the model thinks.
        #expect(machine.apply(.visibleTargetsChanged([clickTarget()], goal: nil), now: t0 + 2) == .none)
        #expect(machine.watchedTarget == nil)

        // The model's next ring replaces it.
        let next = PickyGuideTarget(annotationID: "a2", kind: .click, rect: rect.offsetBy(dx: 0, dy: -50), label: "확인")
        #expect(machine.apply(.visibleTargetsChanged([next], goal: nil), now: t0 + 5) == .none)
        #expect(machine.watchedTarget == next)
        #expect(machine.nextWakeup == t0 + 65)
    }

    @Test func aReplyThatReusesTheSameRingAfterItLeftTheScreenIsANewStep() {
        var machine = started(clickTarget())
        _ = machine.apply(.leftMouseDown(CGPoint(x: rect.midX, y: rect.midY)), now: t0 + 1)
        _ = machine.apply(.visibleTargetsChanged([], goal: nil), now: t0 + 2)
        _ = machine.apply(.visibleTargetsChanged([clickTarget()], goal: nil), now: t0 + 4)
        #expect(machine.watchedTarget == clickTarget())
    }

    @Test func aModelReplyWithoutARingEndsAGuideThatWasWaitingForIt() {
        var machine = started(clickTarget())
        _ = machine.apply(.leftMouseDown(CGPoint(x: rect.midX, y: rect.midY)), now: t0 + 1)
        #expect(machine.apply(.modelAnsweredWithoutTarget, now: t0 + 6) == .ended(.answeredWithoutTarget))

        var waitingForUser = started(clickTarget())
        #expect(waitingForUser.apply(.modelAnsweredWithoutTarget, now: t0) == .none)
        #expect(waitingForUser.isActive)
    }

    @Test func aModelThatNeverAnswersTimesOutSixtySecondsAfterTheClick() {
        var machine = started(clickTarget())
        _ = machine.apply(.leftMouseDown(CGPoint(x: rect.midX, y: rect.midY)), now: t0 + 10)
        #expect(machine.apply(.tick, now: t0 + 69) == .none)
        #expect(machine.apply(.tick, now: t0 + 70) == .ended(.timedOut))
    }

    // MARK: Hover targets

    @Test func restingInsideTheRectForPointSixSecondsCompletesAHover() {
        var machine = started(hoverTarget())
        let inside = CGPoint(x: rect.midX, y: rect.midY)
        _ = machine.apply(.pointerMoved(inside), now: t0 + 1)

        #expect(machine.nextWakeup == t0 + 1.6)
        #expect(machine.apply(.tick, now: t0 + 1.5) == .none)
        #expect(machine.apply(.tick, now: t0 + 1.6) == .stepCompleted(PickyGuideStepCompletion(
            stepNumber: 1, kind: .hover, completedLabel: "보기 메뉴", goal: "메일 보내기", completedLabels: ["보기 메뉴"]
        )))
    }

    @Test func leavingTheRectResetsTheHoverDwell() {
        var machine = started(hoverTarget())
        let inside = CGPoint(x: rect.midX, y: rect.midY)
        _ = machine.apply(.pointerMoved(inside), now: t0 + 1)
        _ = machine.apply(.pointerMoved(CGPoint(x: rect.maxX + 30, y: rect.midY)), now: t0 + 1.4)
        #expect(machine.apply(.tick, now: t0 + 2) == .none)

        _ = machine.apply(.pointerMoved(inside), now: t0 + 2)
        #expect(machine.apply(.tick, now: t0 + 2.5) == .none)
        if case .stepCompleted = machine.apply(.tick, now: t0 + 2.6) {} else {
            Issue.record("A fresh 0.6 s inside the rect should complete the hover")
        }
    }

    @Test func clicksAndMovesOnlyMatterForTheirOwnKind() {
        var hover = started(hoverTarget())
        #expect(hover.apply(.leftMouseDown(CGPoint(x: 5_000, y: 5_000)), now: t0) == .none)
        #expect(hover.isActive)

        var click = started(clickTarget())
        _ = click.apply(.pointerMoved(CGPoint(x: rect.midX, y: rect.midY)), now: t0)
        #expect(click.apply(.tick, now: t0 + 5) == .none)
    }

    // MARK: Steps with nothing to click, and the pill's Done and Stop

    private func scrollStep(id: String = "s1") -> PickyGuideTarget {
        PickyGuideTarget(annotationID: id, kind: .step, label: "아래로 스크롤")
    }

    @Test func aStepAnnotationHasNoRingButStillStartsAGuide() throws {
        let json = """
        {
          "id":"event-guide-002","protocolVersion":"2026-07-23","timestamp":"2026-07-19T00:00:00.000Z",
          "type":"annotationOverlayRequested",
          "request":{
            "id":"guide-002","mode":"replace","annotations":[
              {"id":"s1","shape":"step","label":"아래로 스크롤","step":"2/3"}
            ],
            "screenBounds":{"x":100,"y":200,"width":200,"height":100},"screenshotSize":{"width":400,"height":200}
          }
        }
        """.data(using: .utf8)!
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .annotationOverlayRequested(let request) = envelope.event else {
            Issue.record("Expected annotationOverlayRequested")
            return
        }
        let resolved = try PickyAnnotationOverlayResolver.resolve(request)

        #expect(resolved.first?.shape == .step)
        #expect(resolved.first?.rect == nil)
        #expect(resolved.first?.step == "2/3")
        #expect(resolved.first?.displayFrame == CGRect(x: 100, y: 200, width: 200, height: 100))
        #expect(PickyGuideTarget.first(in: resolved) == scrollStep())
        // Nothing to point the buddy at.
        #expect(try PickyAnnotationPointerTarget.make(#require(resolved.first)) == nil)
    }

    @Test func aStepRefusesGeometryTextAndSpotlightLikeTheTypeScriptSchema() {
        func resolve(_ annotation: PickyAnnotationOverlayAnnotation) throws {
            _ = try PickyAnnotationOverlayResolver.resolve(PickyAnnotationOverlayRequest(
                id: "r", mode: .replace, annotations: [annotation], contextId: "c", contextGeneration: 0,
                screenBounds: PickyCGRect(x: 0, y: 0, width: 200, height: 100),
                screenshotSize: PickyPointerScreenshotSize(width: 200, height: 100)
            ))
        }
        #expect(throws: Never.self) { try resolve(.init(id: "s", shape: .step, label: "스크롤", step: "1/2")) }
        #expect(throws: PickyAnnotationOverlayResolveError.self) { try resolve(.init(id: "s", shape: .step, x: 1, y: 1, w: 2, h: 2)) }
        #expect(throws: PickyAnnotationOverlayResolveError.self) { try resolve(.init(id: "s", shape: .step, x1: 1)) }
        #expect(throws: PickyAnnotationOverlayResolveError.self) { try resolve(.init(id: "s", shape: .step, spotlight: true)) }
        #expect(throws: PickyAnnotationOverlayResolveError.self) { try resolve(.init(id: "s", shape: .step, text: "note")) }
        #expect(throws: PickyAnnotationOverlayResolveError.self) { try resolve(.init(id: "s", shape: .step, step: "next")) }
    }

    @Test func aStepWaitsThroughOutsideClicksAndPointerMoves() {
        var machine = started(scrollStep())

        #expect(machine.apply(.leftMouseDown(CGPoint(x: 5_000, y: 5_000)), now: t0 + 1) == .none)
        #expect(machine.apply(.pointerMoved(CGPoint(x: 10, y: 10)), now: t0 + 2) == .none)
        #expect(machine.apply(.tick, now: t0 + 3) == .none)
        #expect(machine.watchedTarget == scrollStep())
        #expect(machine.isActive)
    }

    @Test func doneCompletesAStepAsConfirmedAndAsksForTheNextOne() {
        var machine = started(scrollStep())
        let output = machine.apply(.userConfirmedDone, now: t0 + 4)

        #expect(output == .stepCompleted(PickyGuideStepCompletion(
            stepNumber: 1, kind: .step, completedLabel: "아래로 스크롤", goal: "메일 보내기",
            completedLabels: ["아래로 스크롤"], source: .confirmed
        )))
        #expect(machine.watchedTarget == nil)
        // The model has 60 s to answer, like after a click.
        #expect(machine.nextWakeup == t0 + 64)
    }

    @Test func doneAlsoFinishesAClickOrHoverStepTheUserDidAnotherWay() {
        var click = started(clickTarget())
        let clickOutput = click.apply(.userConfirmedDone, now: t0 + 1)
        #expect(clickOutput == .stepCompleted(PickyGuideStepCompletion(
            stepNumber: 1, kind: .click, completedLabel: "보내기", goal: "메일 보내기",
            completedLabels: ["보내기"], source: .confirmed
        )))

        var hover = started(hoverTarget())
        if case .stepCompleted(let completion) = hover.apply(.userConfirmedDone, now: t0 + 1) {
            #expect(completion.source == .confirmed)
            #expect(completion.kind == .hover)
        } else {
            Issue.record("Done should complete a hover step")
        }
    }

    @Test func doneOnlyMattersWhileAStepWaitsForTheUser() {
        var idle = PickyGuideSessionMachine()
        #expect(idle.apply(.userConfirmedDone, now: t0) == .none)

        var checking = started(clickTarget())
        _ = checking.apply(.userConfirmedDone, now: t0 + 1)
        #expect(checking.apply(.userConfirmedDone, now: t0 + 2) == .none)
        #expect(checking.isActive)
    }

    @Test func stopEndsTheGuideAtAnyPointAndTakesTheDrawingDown() {
        var idle = PickyGuideSessionMachine()
        #expect(idle.apply(.userStopped, now: t0) == .none)

        var waiting = started(scrollStep())
        #expect(waiting.apply(.userStopped, now: t0 + 1) == .ended(.userStopped))
        #expect(!waiting.isActive)
        #expect(PickyGuideEndReason.userStopped.leavesDrawing)

        var checking = started(clickTarget())
        _ = checking.apply(.userConfirmedDone, now: t0 + 1)
        #expect(checking.apply(.userStopped, now: t0 + 2) == .ended(.userStopped))
    }

    @Test func aStepGivesTheUserThreeMinutesButAClickTargetOnlyOne() {
        var step = started(scrollStep())
        #expect(step.nextWakeup == t0 + 180)
        #expect(step.apply(.tick, now: t0 + 179) == .none)
        #expect(step.apply(.tick, now: t0 + 180) == .ended(.timedOut))

        var click = started(clickTarget())
        #expect(click.nextWakeup == t0 + 60)
        #expect(click.apply(.tick, now: t0 + 60) == .ended(.timedOut))
    }

    @Test func aStepInsteadOfARingIsTheNextStepOnceTheOldOneLeft() {
        var machine = started(clickTarget())
        _ = machine.apply(.leftMouseDown(CGPoint(x: rect.midX, y: rect.midY)), now: t0 + 1)
        _ = machine.apply(.visibleTargetsChanged([], goal: nil), now: t0 + 2)
        _ = machine.apply(.visibleTargetsChanged([scrollStep()], goal: nil), now: t0 + 4)

        #expect(machine.watchedTarget == scrollStep())
        #expect(machine.nextWakeup == t0 + 184)
    }

    @Test func followUpSaysTheUserPressedDoneWhenTheyConfirmed() {
        let confirmed = PickyGuideFollowUpComposer.instruction(for: PickyGuideStepCompletion(
            stepNumber: 2, kind: .step, completedLabel: "아래로 스크롤", goal: "결제 수단 바꾸기",
            completedLabels: ["아래로 스크롤"], source: .confirmed
        ))
        #expect(confirmed.hasPrefix("Guided step 2 done: the user pressed Done for \"아래로 스크롤\"."))
        #expect(!confirmed.contains("clicked"))

        let unlabeled = PickyGuideFollowUpComposer.instruction(for: PickyGuideStepCompletion(
            stepNumber: 1, kind: .step, completedLabel: nil, goal: nil, completedLabels: [], source: .confirmed
        ))
        #expect(unlabeled.contains("the user pressed Done for the step"))
    }

    // MARK: Follow-up text

    @Test func followUpNamesTheStepGoalAndFinishedLabels() {
        let text = PickyGuideFollowUpComposer.instruction(for: PickyGuideStepCompletion(
            stepNumber: 2, kind: .click, completedLabel: "보내기", goal: "메일 보내기", completedLabels: ["새 메일", "보내기"]
        ))
        #expect(text.hasPrefix("Guided step 2 done: the user clicked \"보내기\"."))
        #expect(text.contains("Original goal: 메일 보내기."))
        #expect(text.contains("Completed steps: \"새 메일\", \"보내기\"."))
        #expect(text.contains("only truth"))
        #expect(text.contains("one TARGET, HOVER, or STEP tag"))
    }

    @Test func followUpCopesWithoutGoalOrLabels() {
        let text = PickyGuideFollowUpComposer.instruction(for: PickyGuideStepCompletion(
            stepNumber: 1, kind: .hover, completedLabel: nil, goal: nil, completedLabels: []
        ))
        #expect(text.contains("Original goal: (unknown)."))
        #expect(text.contains("Completed steps: (none labeled)."))
    }

    /// The conversation shows a short localized line; the model-facing English instruction stays separate.
    @Test func followUpShowsAShortLineWithTheStepNumberInsteadOfTheInstruction() {
        let completion = PickyGuideStepCompletion(stepNumber: 2, kind: .click, completedLabel: "보내기", goal: "메일 보내기", completedLabels: ["보내기"])
        let display = PickyGuideFollowUpComposer.displayText(for: completion)
        #expect(display.contains("2"))
        #expect(display != "guide.followUp.displayTranscript")
        #expect(display.count < 40)
        #expect(display != PickyGuideFollowUpComposer.instruction(for: completion))
        #expect(PickyGuideModeCoordinator.followUpSubmissionEnabled)
    }

    /// Guide mode and device control both act on the user's screen, so they never run together.
    @Test func aGuideTargetIsIgnoredWhileADeviceControlRunIsActiveAndStartsOnceItEnds() {
        let coordinator = PickyGuideModeCoordinator()
        var running = true
        coordinator.isDeviceControlActive = { running }
        let target = PickyAgentAnnotation(
            id: "t1", shape: .target, displayFrame: CGRect(x: 0, y: 0, width: 1000, height: 700),
            rect: CGRect(x: 100, y: 100, width: 40, height: 20), label: "보내기"
        )

        coordinator.observe([target])
        #expect(!coordinator.isActive)

        running = false
        coordinator.observe([target])
        #expect(coordinator.isActive)
    }

    /// A coordinator whose guide finished step 1 and sent the follow-up turn `contextID`.
    private func coordinatorAwaitingFollowUpReply(contextID: String) -> PickyGuideModeCoordinator {
        let coordinator = PickyGuideModeCoordinator()
        coordinator.answeredWithoutTargetGrace = 0.01
        coordinator.observe([PickyAgentAnnotation(
            id: "t1", shape: .target, displayFrame: CGRect(x: 0, y: 0, width: 1000, height: 700),
            rect: CGRect(x: 100, y: 100, width: 40, height: 20), label: "계정 메뉴"
        )])
        coordinator.session.userConfirmedDone()
        coordinator.followUpSent(contextID: contextID)
        return coordinator
    }

    /// agentd ends a turn that answered in words with its final `quickReply`, never `mainTurnSettled`.
    /// A follow-up answered that way ("you can see it here") is the end of the guide, and the pill goes.
    @Test func aFinalWordedReplyToTheFollowUpEndsTheGuide() async throws {
        let coordinator = coordinatorAwaitingFollowUpReply(contextID: "follow-up")

        coordinator.apply(.quickReply(PickyQuickReplyEvent(contextId: "follow-up", text: "확인할게요", replyKind: .main, isFinal: false)))
        coordinator.apply(.quickReply(PickyQuickReplyEvent(contextId: "unrelated", text: "다른 답", replyKind: .main, isFinal: true)))
        try await Task.sleep(for: .milliseconds(100))
        #expect(coordinator.isActive)

        coordinator.apply(.quickReply(PickyQuickReplyEvent(contextId: "follow-up", text: "여기서 볼 수 있어요.", replyKind: .main, isFinal: true)))
        for _ in 0..<200 where coordinator.isActive { try await Task.sleep(for: .milliseconds(10)) }
        #expect(!coordinator.isActive)
    }

    /// A reply whose ring comes after a spoken sentence ("[RECT] ... [TARGET] ...") finishes before the
    /// ring shows; the guide keeps waiting for it instead of ending.
    @Test func aFinalReplyThatCarriesTheNextRingKeepsTheGuide() async throws {
        let coordinator = coordinatorAwaitingFollowUpReply(contextID: "follow-up")
        coordinator.apply(.mainVisualNarrationSegmentPrepared(PickyVisualNarrationSegmentPreparedEvent(
            identity: PickyVisualNarrationSegmentIdentity(
                contextId: "follow-up", contextGeneration: 1, turnToken: "turn", segmentId: "s2", ordinal: 2
            ),
            visual: .annotations(PickyAnnotationOverlayRequest(
                id: "r2", mode: .replace,
                annotations: [PickyAnnotationOverlayAnnotation(id: "a2", shape: .target, x: 10, y: 10, w: 40, h: 20, label: "Summary")],
                contextId: "follow-up", contextGeneration: 1
            ))
        )))

        coordinator.apply(.quickReply(PickyQuickReplyEvent(contextId: "follow-up", text: "Summary를 눌러주세요.", replyKind: .main, isFinal: true)))
        try await Task.sleep(for: .milliseconds(100))
        #expect(coordinator.isActive)
    }

    /// The follow-up turn the app raises after a step carries a `displayTranscript`; it is not the user's goal.
    @Test func aGuideFollowUpTurnDoesNotReplaceTheRememberedGoal() {
        let coordinator = PickyGuideModeCoordinator()
        func packet(_ transcript: String, display: String? = nil) -> PickyContextPacket {
            PickyContextPacket(
                id: UUID().uuidString, source: "text", capturedAt: t0, transcript: transcript, selectedText: nil, cwd: nil,
                activeApp: nil, activeWindow: nil, browser: nil, screenshots: [], warnings: [], displayTranscript: display
            )
        }
        coordinator.noteMainContext(packet("메일 보내기"))
        coordinator.noteMainContext(packet("Guided step 1 done: the user clicked \"새 메일\".", display: "안내 1단계 완료"))
        #expect(coordinator.session.goalProvider() == "메일 보내기")
        coordinator.noteMainContext(packet("파일 정리"))
        #expect(coordinator.session.goalProvider() == "파일 정리")
    }
}
