//
//  PickyScheduledMessageCommandTests.swift
//  PickyTests
//
//  App→daemon contract for per-item queue control and delayed-action
//  scheduled messages, plus the projection that feeds the surface back.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyScheduledMessageCommandTests {
    private func makeViewModel() -> (PickySessionListViewModel, FakePickyAgentClient) {
        let client = FakePickyAgentClient()
        // Its own stores: a view model made by another suite ends the edits it finds in the shared ones.
        let defaults = UserDefaults(suiteName: "PickyScheduledMessageCommand-\(UUID().uuidString)")!
        return (
            PickySessionListViewModel(
                client: client, notificationCenter: PickyNoopNotificationCenter(),
                composerDraftStore: PickyUserDefaultsComposerDraftStore(defaults: defaults),
                composerAttachmentDraftStore: PickyUserDefaultsComposerAttachmentDraftStore(defaults: defaults)
            ),
            client
        )
    }

    @Test func perItemQueueCommandsCarryTheTargetedItemID() async throws {
        let (viewModel, client) = makeViewModel()

        try await viewModel.queueCommands.removeQueuedInput(sessionID: "s1", itemID: "q-1")
        try await viewModel.queueCommands.editQueuedFollowUp(sessionID: "s1", itemID: "q-2", text: "  edited  ")
        try await viewModel.queueCommands.sendQueuedFollowUpNow(sessionID: "s1", itemID: "q-3")

        let commands = client.sentCommands
        #expect(commands.map(\.type) == [.removeQueuedInput, .editQueuedFollowUp, .sendQueuedFollowUpNow])
        #expect(commands.map(\.sessionId) == ["s1", "s1", "s1"])
        #expect(commands.map(\.itemId) == ["q-1", "q-2", "q-3"])
        #expect(commands[1].text == "edited")
    }

    @Test func scheduledMessageCommandsCarryDelayAndScheduledID() async throws {
        let (viewModel, client) = makeViewModel()

        try await viewModel.queueCommands.scheduleMessage(sessionID: "s1", text: "check logs", delayMs: 300_000)
        try await viewModel.queueCommands.editScheduledMessage(sessionID: "s1", scheduledID: "d-1", text: "check logs again")
        try await viewModel.queueCommands.sendScheduledMessageNow(sessionID: "s1", scheduledID: "d-2")
        try await viewModel.queueCommands.cancelScheduledMessage(sessionID: "s1", scheduledID: "d-3")

        let commands = client.sentCommands
        #expect(commands.map(\.type) == [
            .scheduleMessage, .editScheduledMessage, .sendScheduledMessageNow, .cancelScheduledMessage,
        ])
        #expect(commands[0].text == "check logs")
        #expect(commands[0].delayMs == 300_000)
        #expect(commands.dropFirst().map(\.scheduledId) == ["d-1", "d-2", "d-3"])
    }

    @Test func emptyOrNonPositiveInputIsRejectedBeforeReachingTheDaemon() async throws {
        let (viewModel, client) = makeViewModel()

        await #expect(throws: (any Error).self) {
            try await viewModel.queueCommands.scheduleMessage(sessionID: "s1", text: "   ", delayMs: 300_000)
        }
        await #expect(throws: (any Error).self) {
            try await viewModel.queueCommands.scheduleMessage(sessionID: "s1", text: "ok", delayMs: 0)
        }
        await #expect(throws: (any Error).self) {
            try await viewModel.queueCommands.editScheduledMessage(sessionID: "s1", scheduledID: "d-1", text: "")
        }

        #expect(client.sentCommands.isEmpty)
    }

    /// Every one of these edits a message the user can still see. Treating "no
    /// answer yet" as success would clear the composer or the row while the daemon
    /// is still deciding, so they wait for the positive acknowledgement.
    @Test func queueCommandsWaitForTheDaemonAcknowledgement() async throws {
        let (viewModel, client) = makeViewModel()

        try await viewModel.queueCommands.removeQueuedInput(sessionID: "s1", itemID: "q-1")
        try await viewModel.queueCommands.editQueuedFollowUp(sessionID: "s1", itemID: "q-2", text: "edited")
        try await viewModel.queueCommands.sendQueuedFollowUpNow(sessionID: "s1", itemID: "q-3")
        try await viewModel.queueCommands.scheduleMessage(sessionID: "s1", text: "later", delayMs: 300_000)
        try await viewModel.queueCommands.editScheduledMessage(sessionID: "s1", scheduledID: "d-1", text: "later still")
        try await viewModel.queueCommands.sendScheduledMessageNow(sessionID: "s1", scheduledID: "d-2")
        try await viewModel.queueCommands.cancelScheduledMessage(sessionID: "s1", scheduledID: "d-3")

        #expect(client.acknowledgementRequirements == Array(repeating: true, count: 7))
        // Attaching a detached runtime and settling the extension's store take seconds.
        #expect(client.acknowledgementTimeouts.allSatisfy { $0 >= 10 })
    }

    /// A row the Pickle already consumed must surface the daemon's rejection so
    /// the panel can report it instead of pretending the edit landed.
    @Test func daemonRejectionSurfacesAsACommandRejection() async throws {
        let (viewModel, client) = makeViewModel()
        client.sendAwaitingErrorResult = PickyErrorEvent(
            code: "queueItemNotFound",
            message: "already delivered",
            commandId: nil
        )

        await #expect(throws: PickyCommandRejection.self) {
            try await viewModel.queueCommands.removeQueuedInput(sessionID: "s1", itemID: "q-1")
        }
    }

    // MARK: - Projection

    @Test func sessionSnapshotCarriesScheduledMessagesIntoTheComposerProjection() throws {
        let json = """
        {
          "id": "s1",
          "title": "Scheduled",
          "status": "running",
          "createdAt": "2026-10-02T01:00:00.000Z",
          "updatedAt": "2026-10-02T01:00:00.000Z",
          "logs": [],
          "tools": [],
          "artifacts": [],
          "changedFiles": [],
          "queuedSteers": [],
          "queuedFollowUps": [],
          "scheduledMessages": [
            {
              "id": "d-1",
              "text": "check deploy logs",
              "dueAt": "2026-10-02T01:05:00.000Z",
              "createdAt": "2026-10-02T01:00:00.000Z"
            }
          ]
        }
        """
        let session = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyAgentSession.self, from: Data(json.utf8))

        #expect(session.scheduledMessages.map(\.id) == ["d-1"])

        let card = PickySessionListViewModel.SessionCard.fromAgentSession(session)
        let store = PickySessionStore(sessionID: "s1")
        store.replace(card: card)
        let projection = PickyConversationComposerProjection(
            metaStore: store.metaStore,
            conversationStore: store.conversationStore,
            queueStore: store.queueStore
        )

        #expect(projection.scheduledMessages.map(\.text) == ["check deploy logs"])
    }

    /// Older daemons omit the field entirely; the queue mutation must still apply.
    @Test func queueSetMutationDecodesWithAndWithoutScheduledMessages() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let withScheduled = """
        {
          "type": "queueSet",
          "queuedSteers": [],
          "queuedFollowUps": [],
          "scheduledMessages": [
            {"id": "d-1", "text": "later", "dueAt": "2026-10-02T01:05:00.000Z", "createdAt": "2026-10-02T01:00:00.000Z"}
          ],
          "steeringMode": "one-at-a-time",
          "followUpMode": "all"
        }
        """
        let withoutScheduled = """
        {
          "type": "queueSet",
          "queuedSteers": [],
          "queuedFollowUps": [],
          "steeringMode": "one-at-a-time",
          "followUpMode": "all"
        }
        """

        let decodedWith = try decoder.decode(PickySessionProjectionMutation.self, from: Data(withScheduled.utf8))
        let decodedWithout = try decoder.decode(PickySessionProjectionMutation.self, from: Data(withoutScheduled.utf8))

        guard case .queueSet(_, _, let scheduled, _, _, let followUpMode) = decodedWith,
              case .queueSet(_, _, let missingScheduled, _, _, _) = decodedWithout else {
            Issue.record("expected queueSet mutations")
            return
        }
        #expect(scheduled.map(\.id) == ["d-1"])
        #expect(followUpMode == .all)
        #expect(missingScheduled.isEmpty)
    }

    // MARK: - Edit mode

    private func editableRow() -> PickyScheduledMessageRow {
        PickyScheduledMessageRow(id: "q-1", kind: .followUp, text: "inspect this", dueAt: nil)
    }

    /// The daemon can reject a save (the Pickle took the message meanwhile). The
    /// typed text has to stay in the composer instead of vanishing with the edit.
    @Test func rejectedEditKeepsEditModeAndTheTypedText() async throws {
        let (viewModel, client) = makeViewModel()
        client.sendAwaitingErrorResult = PickyErrorEvent(
            code: "queueItemNotFound",
            message: "already delivered",
            commandId: nil
        )
        let model = PickyComposerScheduledModel()
        let drafts = DraftRecorder()
        model.handleRowAction(
            editableRow(), action: .edit, in: drafts.composer(viewModel, "original draft")
        )
        #expect(model.editing?.id == "q-1")

        model.submitEdit(in: drafts.composer(viewModel, "fixed text"))
        try await waitUntil { model.actionError != nil }

        #expect(model.editing?.id == "q-1")
        // The composer cleared on Return, then got the typed text back.
        #expect(drafts.values == ["inspect this", "original draft", "fixed text"])
        #expect(model.actionErrorRowID == "q-1")
        #expect(model.actionError == L10n.t("hud.scheduled.alreadyHandled"))
    }

    /// Return must clear the composer at once, even when the projection drops
    /// the row while the save is in flight (a timed edit re-schedules it).
    @Test func returnClearsTheComposerEvenIfTheRowBlinksDuringSave() async throws {
        let (viewModel, _) = makeViewModel()
        let model = PickyComposerScheduledModel()
        let drafts = DraftRecorder()
        model.handleRowAction(
            editableRow(), action: .edit, in: drafts.composer(viewModel, "")
        )

        model.submitEdit(in: drafts.composer(viewModel, "fixed text"))
        #expect(model.editing == nil)
        #expect(drafts.values == ["inspect this", ""])

        model.reconcile(with: PickyScheduledMessagesPresentation(followUps: [], scheduledMessages: []), in: drafts.composer(viewModel, ""))
        #expect(model.actionError == nil)
        #expect(drafts.values == ["inspect this", ""])
    }

    @Test func acceptedEditEndsEditModeAndRestoresThePreviousDraft() async throws {
        let (viewModel, _) = makeViewModel()
        let model = PickyComposerScheduledModel()
        let drafts = DraftRecorder()
        model.handleRowAction(
            editableRow(), action: .edit, in: drafts.composer(viewModel, "original draft")
        )

        model.submitEdit(in: drafts.composer(viewModel, "fixed text"))
        try await waitUntil { model.editing == nil }

        #expect(drafts.values == ["inspect this", "original draft"])
        #expect(model.actionError == nil)
    }

    /// The Pickle can take the follow-up (or the timer can fire) while it is being
    /// edited. Edit mode has to end on its own, without swallowing what was typed.
    @Test func editedRowDisappearingEndsEditModeAndKeepsTheTypedText() async throws {
        let (viewModel, _) = makeViewModel()
        let model = PickyComposerScheduledModel()
        let drafts = DraftRecorder()
        model.handleRowAction(
            editableRow(), action: .edit, in: drafts.composer(viewModel, "original draft")
        )

        model.reconcile(with: PickyScheduledMessagesPresentation(followUps: [], scheduledMessages: []), in: drafts.composer(viewModel, "fixed text"))

        #expect(model.editing == nil)
        // The typed text was not sent, and neither was the draft from before the edit.
        #expect(drafts.values == ["inspect this", "fixed text\n\noriginal draft"])
        #expect(model.actionError == L10n.t("hud.scheduled.edit.alreadySent.unsaved"))
        #expect(model.composerVisibleError(isSurfaceVisible: false) != nil)
    }

    /// Sending or deleting the last row from the open panel removes the bar.
    /// The next scheduled message must bring it back collapsed.
    @Test func panelClosesWhenTheLastRowIsGoneAndStaysOpenWhileRowsRemain() {
        let composer = DraftRecorder().composer(makeViewModel().0, "")
        let model = PickyComposerScheduledModel()
        model.togglePanel()
        let oneLeft = PickyScheduledMessagesPresentation(
            followUps: [PickyQueueItem(text: "next", enqueuedAt: Date(), id: "q-2")],
            scheduledMessages: []
        )

        model.reconcile(with: oneLeft, in: composer)
        #expect(model.isPanelExpanded)

        model.reconcile(with: PickyScheduledMessagesPresentation(followUps: [], scheduledMessages: []), in: composer)
        #expect(!model.isPanelExpanded)

        model.reconcile(with: oneLeft, in: composer)
        #expect(!model.isPanelExpanded)
    }

    @Test func editModeSurvivesWhileTheEditedRowIsStillScheduled() async throws {
        let (viewModel, _) = makeViewModel()
        let model = PickyComposerScheduledModel()
        model.handleRowAction(
            editableRow(), action: .edit, in: DraftRecorder().composer(viewModel, "original draft")
        )

        model.reconcile(with: PickyScheduledMessagesPresentation(
            followUps: [PickyQueueItem(text: "inspect this", enqueuedAt: Date(), id: "q-1")],
            scheduledMessages: []
        ), in: DraftRecorder().composer(viewModel, "inspect this"))

        #expect(model.editing?.id == "q-1")
        #expect(model.actionError == nil)
    }

    /// Row errors are printed inside the expanded panel. Anywhere else the
    /// composer has to show them, or a failed command looks like it worked.
    @Test func scheduledErrorsSurfaceInTheComposerWhenThePanelCannotShowThem() async throws {
        let (viewModel, client) = makeViewModel()
        client.sendAwaitingErrorResult = PickyErrorEvent(code: "queueItemNotFound", message: "gone", commandId: nil)
        let model = PickyComposerScheduledModel()
        model.handleRowAction(
            editableRow(), action: .sendNow, in: DraftRecorder().composer(viewModel, "")
        )
        try await waitUntil { model.actionError != nil }

        #expect(model.composerVisibleError(isSurfaceVisible: false) != nil)
        #expect(model.composerVisibleError(isSurfaceVisible: true) != nil, "collapsed panel hides the error")
        model.togglePanel()
        #expect(model.composerVisibleError(isSurfaceVisible: true) == nil, "expanded panel prints it itself")
    }

    private func heldInput(_ id: String, images: Int?) -> PickyHeldInput {
        PickyHeldInput(id: id, kind: .steering, text: "message \(id)", enqueuedAt: Date(), heldAt: Date(), attachedImagesCount: images)
    }

    /// A stop holds queued messages with their screen images; each row sends, edits, or deletes one of them by its id.
    @Test func heldRowsSendEditAndDeleteThroughThePerItemQueueCommands() async throws {
        let (viewModel, client) = makeViewModel()
        let model = PickyComposerScheduledModel()
        let presentation = PickyScheduledMessagesPresentation(
            heldInputs: [heldInput("h-1", images: 1), heldInput("h-2", images: nil)],
            followUps: [],
            scheduledMessages: []
        )
        let rows = presentation.rows
        #expect(rows.map(\.kind) == [.held, .held])
        #expect(rows.map(\.meta) == [L10n.t("hud.scheduled.row.images", Int64(1)), nil])

        model.handleRowAction(rows[0], action: .sendNow, in: DraftRecorder().composer(viewModel, ""))
        try await waitUntil { client.sentCommands.count == 1 }
        model.confirmDelete(rows[1], in: DraftRecorder().composer(viewModel, ""))
        try await waitUntil { client.sentCommands.count == 2 }
        model.handleRowAction(rows[0], action: .edit, in: DraftRecorder().composer(viewModel, ""))
        model.submitEdit(in: DraftRecorder().composer(viewModel, "look at the red button"))
        try await waitUntil { client.sentCommands.count == 3 }

        #expect(client.sentCommands.map(\.type) == [.sendQueuedFollowUpNow, .removeQueuedInput, .editQueuedFollowUp])
        #expect(client.sentCommands.map(\.itemId) == ["h-1", "h-2", "h-1"])
        #expect(client.sentCommands.last?.text == "look at the red button")
    }

    @Test func heldMessageWhoseImagesAreGoneSaysSoInsteadOfSendingItsWords() async throws {
        let (viewModel, client) = makeViewModel()
        client.sendAwaitingErrorResult = PickyErrorEvent(code: "heldInputImagesMissing", message: "gone", commandId: nil)
        let model = PickyComposerScheduledModel()
        let row = PickyScheduledMessagesPresentation(heldInputs: [heldInput("h-1", images: 1)], followUps: [], scheduledMessages: []).rows[0]

        model.handleRowAction(row, action: .sendNow, in: DraftRecorder().composer(viewModel, ""))
        try await waitUntil { model.actionError != nil }

        #expect(model.actionError == L10n.t("hud.scheduled.held.imagesMissing"))
        #expect(model.actionErrorRowID == "h-1")
    }

    /// Held messages wait for the user, so a stop that adds some opens the list once.
    @Test func newlyHeldMessagesOpenTheScheduledList() {
        let composer = DraftRecorder().composer(makeViewModel().0, "")
        let model = PickyComposerScheduledModel()
        let none = PickyScheduledMessagesPresentation(followUps: [], scheduledMessages: [])
        let held = PickyScheduledMessagesPresentation(heldInputs: [heldInput("h-1", images: 1)], followUps: [], scheduledMessages: [])

        model.reconcile(with: none, in: composer)
        model.reconcile(with: held, in: composer)
        #expect(model.isPanelExpanded)

        model.togglePanel()
        model.reconcile(with: held, in: composer)
        #expect(!model.isPanelExpanded)

        // Opening a Pickle whose held messages were made while its composer was not on screen (a stop from the card menu).
        model.reset()
        model.reconcile(with: held, in: composer)
        #expect(model.isPanelExpanded)
    }

    @Test func submittingWhileEditingSavesTheScheduledMessageInsteadOfSending() {
        #expect(
            PickyComposerSubmitRoute.route(
                editingScheduledRowID: nil,
                editingScheduledRowKind: nil,
                submitKind: .steer
            ) == .send(.steer)
        )
        #expect(
            PickyComposerSubmitRoute.route(
                editingScheduledRowID: "d-1",
                editingScheduledRowKind: .timed,
                submitKind: .steer
            ) == .saveScheduledEdit(id: "d-1", kind: .timed)
        )
        #expect(
            PickyComposerSubmitRoute.route(
                editingScheduledRowID: "q-1",
                editingScheduledRowKind: .followUp,
                submitKind: .followUp
            ) == .saveScheduledEdit(id: "q-1", kind: .followUp)
        )
    }

    private func waitUntil(
        timeout: Duration = .seconds(2),
        _ condition: () -> Bool
    ) async throws {
        let deadline = ContinuousClock.now.advanced(by: timeout)
        while !condition() {
            if ContinuousClock.now >= deadline {
                Issue.record("condition did not become true within \(timeout)")
                return
            }
            try await Task.sleep(for: .milliseconds(5))
        }
    }
}

/// Records what the composer's editor was asked to show, in order.
@MainActor
private final class DraftRecorder {
    private(set) var values: [String] = []

    /// The composer as it stands with `text` typed in it.
    func composer(_ commands: any PickySessionCommands, _ text: String) -> PickyScheduledEditComposer {
        PickyScheduledEditComposer(
            commands: commands, sessionID: "s1", content: PickyComposerContent(text: text),
            apply: { self.values.append($0.text) }
        )
    }
}
