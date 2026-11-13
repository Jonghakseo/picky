//
//  PickyMainQuestionPanelPolicyTests.swift
//  PickyTests
//

import AppKit
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMainQuestionPanelPolicyTests {
    @Test
    func activityOverlayShowsWheneverLiveActivityOrPendingQuestionExists() {
        // Presence-based and voiceState-independent: typed/external main turns keep
        // the cursor idle, and chips are intentionally kept through `.responding`
        // (they linger beside the response bubble, then fade via a deferred clear).
        #expect(PickyMainActivityOverlayPolicy.shouldShow(
            hasActivities: true,
            hasPendingQuestion: false,
            questionPanelIsOnThisScreen: false
        ))
        #expect(PickyMainActivityOverlayPolicy.shouldShow(
            hasActivities: false,
            hasPendingQuestion: true,
            questionPanelIsOnThisScreen: false
        ))
        #expect(!PickyMainActivityOverlayPolicy.shouldShow(
            hasActivities: false,
            hasPendingQuestion: false,
            questionPanelIsOnThisScreen: false
        ))
    }

    /// Regression (VM check, 2026-11-14): beside the pointer, the "waiting for your answer" chip covered the
    /// question panel's options and its Skip and Submit buttons. The chips leave the panel's screen and stay
    /// on the others, where they are the only sign that a question is waiting.
    @Test
    func activityOverlayLeavesTheScreenThatShowsTheQuestionPanel() {
        #expect(!PickyMainActivityOverlayPolicy.shouldShow(
            hasActivities: false,
            hasPendingQuestion: true,
            questionPanelIsOnThisScreen: true
        ))
        // An app-local question (device control approval) uses the same panel while tool chips are live.
        #expect(!PickyMainActivityOverlayPolicy.shouldShow(
            hasActivities: true,
            hasPendingQuestion: false,
            questionPanelIsOnThisScreen: true
        ))
    }

    @Test
    func cancellationUsesMainExtensionUiCancelledPayload() {
        #expect(PickyMainQuestionPanelPolicy.cancellationValue == .object(["cancelled": .bool(true)]))
    }

    @Test
    func escapeCancelsOnlyWhenTheFirstResponderHasNoMarkedText() {
        #expect(PickyMainQuestionPanelPolicy.shouldCancelOnEscape(firstResponderHasMarkedText: false))
        #expect(!PickyMainQuestionPanelPolicy.shouldCancelOnEscape(firstResponderHasMarkedText: true))
    }

    @Test
    func panelPresentationTracksRequestPresence() {
        #expect(!PickyMainQuestionPanelPolicy.shouldPresent(request: nil))
        #expect(PickyMainQuestionPanelPolicy.shouldPresent(request: request()))
    }

    @Test
    func answerRejectionKeepsThePendingQuestionVisible() {
        let rejection = PickyErrorEvent(code: "bad_message", message: "Unknown extension UI request", commandId: "answer-1")

        #expect(!PickyMainQuestionPanelPolicy.shouldClearPendingQuestion(after: rejection))
        #expect(PickyMainQuestionPanelPolicy.shouldClearPendingQuestion(after: nil))
    }

    @Test
    func panelHeightIsCappedToTheVisibleScreen() {
        #expect(PickyMainQuestionPanelLayout.cappedHeight(fittingHeight: 900, visibleScreenHeight: 800) == 560)
        #expect(PickyMainQuestionPanelLayout.cappedHeight(fittingHeight: 180, visibleScreenHeight: 800) == 180)
    }

    @Test
    func panelOpensCenteredOnTheScreenRegardlessOfCursor() {
        // Secondary display to the right, menu bar excluded from the visible frame.
        let visibleFrame = CGRect(x: 1440, y: 0, width: 1920, height: 1050)
        let frame = PickyMainQuestionPanelLayout.centeredFrame(size: CGSize(width: 380, height: 300), in: visibleFrame)

        #expect(frame.midX == visibleFrame.midX)
        #expect(frame.midY == visibleFrame.midY)
        #expect(frame.size == CGSize(width: 380, height: 300))
    }

    @Test
    func formScrollsOnlyPastTheCap() {
        #expect(PickyMainQuestionPanelLayout.scrollViewHeight(contentHeight: 380) == 380)
        #expect(PickyMainQuestionPanelLayout.scrollViewHeight(contentHeight: 900) == PickyMainQuestionPanelLayout.maximumScrollableContentHeight)
    }

    @Test
    func multipleQuestionRequestsUseStepsAndResetToTheFirstQuestion() {
        let viewModel = PickyMainQuestionPanelViewModel()
        let questions = [textQuestion(id: "first"), textQuestion(id: "second")]

        viewModel.configure(request: request(questions: questions))
        #expect(viewModel.usesSteps)
        #expect(viewModel.currentStepIndex == 0)
        #expect(viewModel.isFirstStep)
        #expect(!viewModel.isLastStep)

        viewModel.formState.textValues["first"] = "ready"
        viewModel.goNext()
        #expect(viewModel.currentStepIndex == 1)

        viewModel.configure(request: request(id: "replacement", questions: questions))
        #expect(viewModel.currentStepIndex == 0)
        #expect(viewModel.isFirstStep)
    }

    @Test
    func wizardOnlyAdvancesWhenTheCurrentRequiredQuestionIsSatisfied() {
        let viewModel = PickyMainQuestionPanelViewModel()
        viewModel.configure(request: request(questions: [textQuestion(id: "first"), textQuestion(id: "second")]))

        #expect(!viewModel.isCurrentStepSubmittable)
        viewModel.goNext()
        #expect(viewModel.currentStepIndex == 0)

        viewModel.formState.textValues["first"] = "answer"
        #expect(viewModel.isCurrentStepSubmittable)
        viewModel.goNext()
        #expect(viewModel.currentStepIndex == 1)
        #expect(viewModel.isLastStep)
    }

    @Test
    func wizardBackNavigationPreservesTheCurrentAnswer() {
        let viewModel = PickyMainQuestionPanelViewModel()
        viewModel.configure(request: request(questions: [textQuestion(id: "first"), textQuestion(id: "second")]))
        viewModel.formState.textValues["first"] = "preserved"
        viewModel.goNext()
        viewModel.goBack()

        #expect(viewModel.currentStepIndex == 0)
        #expect(viewModel.formState.textValues["first"] == "preserved")
    }

    @Test
    func answerFailureOnlyReopensTheActiveRequest() {
        let error = PickyMainQuestionPanelAnswerError(message: "delivery failed")

        #expect(PickyMainQuestionPanelPolicy.shouldReopenAfterAnswerFailure(
            requestID: "request-1",
            activeRequestID: "request-1",
            error: error
        ))
        #expect(!PickyMainQuestionPanelPolicy.shouldReopenAfterAnswerFailure(
            requestID: "request-1",
            activeRequestID: "request-2",
            error: error
        ))
        #expect(!PickyMainQuestionPanelPolicy.shouldReopenAfterAnswerFailure(
            requestID: "request-1",
            activeRequestID: "request-1",
            error: nil
        ))
    }

    @Test
    func voiceHintIsOfferedOnlyWhereASpokenReplyCanAnswer() {
        // A spoken reply cancels the panel. The agent reads it as the answer to an ordinary
        // question, but a Gmail permission treats the cancellation as "don't allow".
        let viewModel = PickyMainQuestionPanelViewModel()
        viewModel.configure(request: request(id: "ordinary"))
        #expect(viewModel.acceptsVoiceAnswer)

        viewModel.configure(request: request(
            id: "gmail",
            presentation: PickyExtensionUiPresentation(
                code: .connectorGmailSearch,
                params: PickyExtensionUiPresentationParams(query: "from:alice")
            )
        ))
        #expect(!viewModel.acceptsVoiceAnswer)
    }

    private func request(
        id: String = "main-question",
        questions: [PickyExtensionUiQuestion] = [],
        presentation: PickyExtensionUiPresentation? = nil
    ) -> PickyExtensionUiRequest {
        PickyExtensionUiRequest(
            id: id,
            sessionId: "picky-main",
            method: "askUserQuestion",
            title: "Continue?",
            questions: questions,
            createdAt: Date(timeIntervalSince1970: 0),
            presentation: presentation
        )
    }

    private func textQuestion(id: String) -> PickyExtensionUiQuestion {
        PickyExtensionUiQuestion(
            id: id,
            type: .text,
            prompt: id,
            label: nil,
            options: nil,
            allowOther: nil,
            required: true,
            placeholder: nil,
            defaultValue: nil
        )
    }

    @Test
    func bareDigitsPickOptionsUnlessATextFieldOrModifierTakesThem() {
        #expect(PickyQuestionKeyPolicy.optionNumber(characters: "3", hasShortcutModifier: false, isEditingText: false) == 3)
        #expect(PickyQuestionKeyPolicy.optionNumber(characters: "3", hasShortcutModifier: false, isEditingText: true) == nil)
        #expect(PickyQuestionKeyPolicy.optionNumber(characters: "3", hasShortcutModifier: true, isEditingText: false) == nil)
        #expect(PickyQuestionKeyPolicy.optionNumber(characters: "0", hasShortcutModifier: false, isEditingText: false) == nil)
        #expect(PickyQuestionKeyPolicy.optionNumber(characters: "a", hasShortcutModifier: false, isEditingText: false) == nil)
    }

    @Test
    func returnSubmitsOnlyWhenNoTextFieldOrModifierTakesIt() {
        #expect(PickyQuestionKeyPolicy.handlesReturn(hasModifier: false, isEditingText: false))
        // A focused field keeps Return for IME commit and its own submit.
        #expect(!PickyQuestionKeyPolicy.handlesReturn(hasModifier: false, isEditingText: true))
        #expect(!PickyQuestionKeyPolicy.handlesReturn(hasModifier: true, isEditingText: false))
    }
}
