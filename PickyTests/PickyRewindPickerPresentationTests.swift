//
//  PickyRewindPickerPresentationTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyRewindPickerPresentationTests {
    /// user, reply, user, reply, user (waiting for an answer), the shape of a conversation that is still going.
    private func conversation(endingWithAnswer: Bool = true) -> [PickyRewindTarget] {
        var rows = [
            PickyRewindTarget(entryId: "u1", role: .user, preview: "첫 요청"),
            PickyRewindTarget(entryId: "a1", role: .assistant, preview: "첫 답"),
            PickyRewindTarget(entryId: "u2", role: .user, preview: "둘째 요청"),
            PickyRewindTarget(entryId: "a2", role: .assistant, preview: "둘째 답"),
        ]
        if endingWithAnswer {
            rows[3].selectable = false
        } else {
            rows.append(PickyRewindTarget(entryId: "u3", role: .user, preview: "답을 기다리는 요청"))
        }
        return rows
    }

    private func states(_ presentation: PickyRewindPickerPresentation) -> [PickyRewindPickerPresentation.RowState] {
        presentation.targets.indices.map { presentation.rowState(at: $0) }
    }

    @Test func nothingPickedMarksOnlyTheNewestAnswerAsCurrent() {
        let presentation = PickyRewindPickerPresentation(targets: conversation(), selectedID: nil)

        #expect(states(presentation) == [.normal, .normal, .normal, .current])
        #expect(presentation.mode == .none)
        #expect(presentation.summary == .pickToSeeRemoved)
        #expect(presentation.confirmTitleKey == "hud.rewind.confirm")
        #expect(presentation.dividerPlacement == nil)
    }

    @Test func pickingAnAnswerKeepsItAndRemovesEverythingBelow() {
        let presentation = PickyRewindPickerPresentation(targets: conversation(), selectedID: "a1")

        #expect(states(presentation) == [.normal, .chosen, .removed, .removed])
        #expect(presentation.mode == .keepAnswer)
        #expect(presentation.dividerPlacement == .below(entryID: "a1"))
        #expect(presentation.removedUserMessageCount == 1)
        #expect(presentation.summary == .removesMessagesAndReplies(messageCount: 1))
        #expect(presentation.confirmTitleKey == "hud.rewind.confirm.keep")
    }

    @Test func pickingAMessageSendsItBackToTheInputBoxSoTheDividerSitsAboveIt() {
        let presentation = PickyRewindPickerPresentation(targets: conversation(), selectedID: "u2")

        #expect(states(presentation) == [.normal, .normal, .chosen, .removed])
        #expect(presentation.mode == .editMessage)
        #expect(presentation.dividerPlacement == .above(entryID: "u2"))
        // The picked message itself leaves the conversation, so it counts.
        #expect(presentation.removedUserMessageCount == 1)
        #expect(presentation.summary == .messageReturnsReplyRemoved)
        #expect(presentation.confirmTitleKey == "hud.rewind.confirm.edit")
    }

    @Test func pickingAnEarlierMessageCountsEveryMessageThatLeaves() {
        let presentation = PickyRewindPickerPresentation(targets: conversation(), selectedID: "u1")

        #expect(presentation.removedUserMessageCount == 2)
        #expect(presentation.summary == .messageReturnsLaterRemoved)
    }

    @Test func theNewestMessageWithoutAnAnswerCanBePickedAndHasNothingAfterIt() {
        let presentation = PickyRewindPickerPresentation(targets: conversation(endingWithAnswer: false), selectedID: "u3")

        #expect(states(presentation) == [.normal, .normal, .normal, .normal, .chosen])
        #expect(presentation.summary == .messageReturns)
        #expect(presentation.removedUserMessageCount == 1)
    }

    @Test func aSelectionThatCannotBePickedCountsAsNone() {
        let targets = conversation()

        #expect(PickyRewindPickerPresentation(targets: targets, selectedID: "a2").selectedTarget == nil)
        #expect(PickyRewindPickerPresentation(targets: targets, selectedID: "gone").mode == .none)
    }

    @Test func arrowKeysMoveBetweenSelectableRowsAndStopAtTheEnds() {
        let targets = conversation()

        // Nothing picked yet: up starts from the newest row that can be picked, down from the oldest.
        #expect(PickyRewindPickerPresentation(targets: targets, selectedID: nil).selectionMoved(by: -1) == "u2")
        #expect(PickyRewindPickerPresentation(targets: targets, selectedID: nil).selectionMoved(by: 1) == "u1")
        #expect(PickyRewindPickerPresentation(targets: targets, selectedID: "u2").selectionMoved(by: 1) == "u2")
        #expect(PickyRewindPickerPresentation(targets: targets, selectedID: "u2").selectionMoved(by: -1) == "a1")
        #expect(PickyRewindPickerPresentation(targets: targets, selectedID: "u1").selectionMoved(by: -1) == "u1")
    }

    @Test func rowWordingNamesCancelledAnswersAndWhatIsInsideATableOrCodeBlock() {
        #expect(PickyRewindTarget(entryId: "a", role: .assistant, preview: "", previewKind: .empty, status: .cancelled).displayText == L10n.t("hud.rewind.preview.cancelled"))
        #expect(PickyRewindTarget(entryId: "a", role: .assistant, preview: "", status: .failed).displayText == L10n.t("hud.rewind.preview.failed"))
        #expect(PickyRewindTarget(entryId: "a", role: .assistant, preview: "Name · Count", previewKind: .table).displayText == L10n.t("hud.rewind.preview.table", "Name · Count"))
        #expect(PickyRewindTarget(entryId: "a", role: .assistant, preview: "let x = 1", previewKind: .code, codeLanguage: "swift").displayText == "\(L10n.t("hud.rewind.preview.codeLanguage", "swift")) · let x = 1")
        #expect(PickyRewindTarget(entryId: "a", role: .assistant, preview: "", previewKind: .code).displayText == L10n.t("hud.rewind.preview.code"))
        // Only images: the text itself says so, and no second chip repeats it.
        let imagesOnly = PickyRewindTarget(entryId: "u", role: .user, preview: "", previewKind: .empty, imageCount: 2)
        #expect(imagesOnly.displayText == L10n.t("hud.rewind.images", 2))
        #expect(!imagesOnly.showsImageChip)
        #expect(PickyRewindTarget(entryId: "u", role: .user, preview: "사진 봐줘", imageCount: 1).showsImageChip)
    }

    @Test func aTargetFromTheDaemonDecodesWithFutureValuesFallingBack() throws {
        let json = #"{"entryId":"x","role":"assistant","preview":"p","previewKind":"hologram","status":"mystery"}"#
        let target = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyRewindTarget.self, from: Data(json.utf8))

        #expect(target.previewKind == .text)
        #expect(target.status == .normal)
        #expect(target.selectable)
        #expect(target.imageCount == 0)
    }
}
