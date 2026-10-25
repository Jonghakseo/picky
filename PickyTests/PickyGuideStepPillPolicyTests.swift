import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// The guide pill's content per guide phase and its spot relative to the main cancel pill.
/// docs/device-control-design.md 4.9 and 8.1.
@MainActor
struct PickyGuideStepPillPolicyTests {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private let rect = CGRect(x: 200, y: 263, width: 32, height: 12)

    private func machine(waitingOn target: PickyGuideTarget) -> PickyGuideSessionMachine {
        var machine = PickyGuideSessionMachine()
        _ = machine.apply(.visibleTargetsChanged([target], goal: "goal"), now: t0)
        return machine
    }

    @Test func noGuideMeansNoPill() {
        #expect(PickyGuidePillPresentation(machine: PickyGuideSessionMachine()) == nil)
    }

    @Test func everyStepThatWaitsForTheUserShowsThePill() {
        let click = machine(waitingOn: PickyGuideTarget(annotationID: "a", kind: .click, rect: rect))
        let hover = machine(waitingOn: PickyGuideTarget(annotationID: "h", kind: .hover, rect: rect))
        let step = machine(waitingOn: PickyGuideTarget(annotationID: "s", kind: .step))

        #expect(PickyGuidePillPresentation(machine: click) == PickyGuidePillPresentation(phase: .waiting, stepNumber: 1))
        #expect(PickyGuidePillPresentation(machine: hover) == PickyGuidePillPresentation(phase: .waiting, stepNumber: 1))
        // Only a step with nothing to click stresses Done and explains it.
        let stepPill = PickyGuidePillPresentation(machine: step)
        #expect(stepPill == PickyGuidePillPresentation(phase: .emphasized, stepNumber: 1))
        #expect(stepPill?.showsHint == true)
        #expect(PickyGuidePillPresentation(machine: click)?.showsHint == false)
    }

    @Test func afterDoneThePillChecksTheScreenUntilTheNextStepArrives() {
        var guide = machine(waitingOn: PickyGuideTarget(annotationID: "s", kind: .step))
        _ = guide.apply(.userConfirmedDone, now: t0 + 1)

        // Still the step just finished while Picky looks at the screen.
        let checking = PickyGuidePillPresentation(machine: guide)
        #expect(checking == PickyGuidePillPresentation(phase: .checking, stepNumber: 1))
        #expect(checking?.showsButtons == false)

        _ = guide.apply(.visibleTargetsChanged([], goal: nil), now: t0 + 2)
        _ = guide.apply(.visibleTargetsChanged([PickyGuideTarget(annotationID: "n", kind: .click, rect: rect)], goal: nil), now: t0 + 3)
        #expect(PickyGuidePillPresentation(machine: guide) == PickyGuidePillPresentation(phase: .waiting, stepNumber: 2))

        _ = guide.apply(.userStopped, now: t0 + 4)
        #expect(PickyGuidePillPresentation(machine: guide) == nil)
    }

    @Test func theStepNumberIsPickysCountNotTheNumberAModelWrote() throws {
        // An older conversation may still have the model write step="5/9"; the tag keeps working, the number is ignored.
        let display = CGRect(x: 0, y: 0, width: 1000, height: 700)
        let tagged = PickyAgentAnnotation(id: "t", shape: .target, displayFrame: display, rect: rect, label: "Send", step: "5/9")
        let target = try #require(PickyGuideTarget(annotation: tagged))
        let guide = machine(waitingOn: target)
        #expect(PickyGuidePillPresentation(machine: guide)?.stepNumber == 1)
    }

    // MARK: Placement

    private let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
    private let panelSize = CGSize(width: 360, height: 90)

    @Test func theGuidePillTakesTheCancelPillsSpotWhenThatPillIsHidden() {
        let frame = PickyGuideStepPillPolicy.panelFrame(
            panelSize: panelSize, screenFrame: screen, topInset: 64, cancelPillContentFrame: nil
        )
        #expect(frame.midX == screen.midX)
        #expect(frame.maxY == screen.maxY - 64)
    }

    @Test func theGuidePillSitsSixPointsBelowTheCancelPillsContent() {
        let cancelContent = CGRect(x: 620, y: 770, width: 200, height: 40)
        let frame = PickyGuideStepPillPolicy.panelFrame(
            panelSize: panelSize, screenFrame: screen, topInset: 64, cancelPillContentFrame: cancelContent
        )
        #expect(frame.maxY == cancelContent.minY - 6)
        #expect(frame.midX == screen.midX)
    }

    @Test func placementFollowsTheScreenTheCursorIsOn() {
        let second = CGRect(x: 1440, y: -200, width: 1920, height: 1080)
        let frame = PickyGuideStepPillPolicy.panelFrame(
            panelSize: panelSize, screenFrame: second, topInset: 64, cancelPillContentFrame: nil
        )
        #expect(frame.midX == second.midX)
        #expect(frame.maxY == second.maxY - 64)
    }

    // MARK: Dismiss control

    @Test func aStepAloneLeavesNothingToDismissWhileARingStillDoes() {
        let display = CGRect(x: 0, y: 0, width: 1000, height: 700)
        let step = PickyAgentAnnotation(id: "s", shape: .step, displayFrame: display, label: nil, step: "1/2")
        let ring = PickyAgentAnnotation(id: "t", shape: .target, displayFrame: display, rect: rect, label: nil)

        let stepOnly = PickyInteractionState(agentAnnotations: [step], agentAnnotationsDismissible: true)
        #expect(!PickyInteractionProjection(state: stepOnly).showsAgentAnnotationDismissControl)
        let withRing = PickyInteractionState(agentAnnotations: [ring], agentAnnotationsDismissible: true)
        #expect(PickyInteractionProjection(state: withRing).showsAgentAnnotationDismissControl)
    }
}
