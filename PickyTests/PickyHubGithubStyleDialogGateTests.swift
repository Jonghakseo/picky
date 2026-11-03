//
//  PickyHubGithubStyleDialogGateTests.swift
//  PickyTests
//
//  When the Hub's response style editor may close (docs/github-connector-plan.md 11.9): the modal host asks the gate for every Esc,
//  backdrop click, close button, and "취소". Unsaved changes are asked about once, and while the delete question is open Esc only folds it.
//

import Testing
@testable import Picky

@MainActor
struct PickyHubGithubStyleDialogGateTests {
    @Test func aDialogWithNothingUnsavedClosesAtOnce() {
        let gate = PickyHubGithubStyleDialogGate()
        #expect(gate.attemptClose())
        #expect(!gate.isAskingDiscard)
    }

    @Test func unsavedChangesAreAskedAboutOnceAndEscFoldsTheQuestionInsteadOfClosing() {
        let gate = PickyHubGithubStyleDialogGate()
        gate.isDirty = true
        #expect(!gate.attemptClose())
        #expect(gate.isAskingDiscard)
        // Esc while asked goes back to editing; the next close asks again, since nothing was decided.
        #expect(!gate.attemptClose())
        #expect(!gate.isAskingDiscard)
        #expect(!gate.attemptClose())
        #expect(gate.isAskingDiscard)
    }

    @Test func choosingToDiscardOrHavingSavedClosesWithoutAskingAgain() {
        let gate = PickyHubGithubStyleDialogGate()
        gate.isDirty = true
        gate.allowsClose = true
        #expect(gate.attemptClose())
        #expect(!gate.isAskingDiscard)
    }

    @Test func whileTheDeleteQuestionIsOpenEscOnlyFoldsItEvenWithUnsavedChanges() {
        let gate = PickyHubGithubStyleDialogGate()
        gate.isDirty = true
        gate.isConfirmingDelete = true
        #expect(!gate.attemptClose())
        #expect(!gate.isConfirmingDelete && !gate.isAskingDiscard)
        // Only the next close asks about the unsaved text.
        #expect(!gate.attemptClose())
        #expect(gate.isAskingDiscard)
    }

    @Test func aDialogWaitingForTheHostDoesNotCloseUnderTheCommand() {
        let gate = PickyHubGithubStyleDialogGate()
        gate.isBusy = true
        #expect(!gate.attemptClose())
        #expect(!gate.isAskingDiscard)
        gate.isBusy = false
        #expect(gate.attemptClose())
    }
}
