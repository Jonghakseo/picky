//
//  PickyComposerScheduledModel.swift
//  Picky
//
//  Composer-owned state for messages that have not been sent yet: queued
//  follow-ups and delayed-action timed messages. It keeps the per-row
//  mutations and the "send when" menu out of the editor's own view state so
//  typing never touches them.
//

import Combine
import Foundation

/// What the composer's editor holds: the words and the attachment chips.
struct PickyComposerContent: Equatable {
    var text: String
    var attachmentPaths: [String] = []

    /// This content ahead of `other`, the way a failed send comes back.
    func ahead(of other: PickyComposerContent) -> PickyComposerContent {
        PickyComposerContent(
            text: PickyComposerFailedSubmissionRestorePolicy.draft(restoring: text, into: other.text),
            attachmentPaths: PickyComposerFailedSubmissionRestorePolicy.attachmentPaths(
                restoring: attachmentPaths, into: other.attachmentPaths)
        )
    }
}

/// A waiting message that is being edited in the composer.
struct PickyScheduledMessageEdit: Equatable {
    let id: String
    let kind: PickyScheduledMessageRow.Kind
    /// The message's words when the edit began; they go out if the message is sent first.
    let originalText: String
    /// What the composer held before the edit started.
    var restored: PickyComposerContent
    /// A save got no answer, so the message may have gone out with this edit.
    var isUnconfirmed = false

    /// What stays once the message went out without this edit. Unchanged words were sent, so keeping them would repeat
    /// the message; changed words and added files were not. `nil` when nothing of the edit is left unsent.
    func unsent(of edited: PickyComposerContent) -> PickyComposerContent? {
        if isUnconfirmed { return edited }
        let typed = edited.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let isChanged = !typed.isEmpty && typed != originalText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isChanged || !edited.attachmentPaths.isEmpty else { return nil }
        return PickyComposerContent(text: isChanged ? edited.text : "", attachmentPaths: edited.attachmentPaths)
    }

    func sentNotice(hasUnsent: Bool) -> String {
        if isUnconfirmed { return L10n.t("hud.composer.sendError.unconfirmed") }
        return L10n.t(hasUnsent ? "hud.scheduled.edit.alreadySent.unsaved" : "hud.scheduled.edit.alreadySent")
    }
}

/// The composer an edit works on: one Pickle's commands, what its editor holds now, and how to replace that.
@MainActor
struct PickyScheduledEditComposer {
    let commands: any PickySessionCommands
    let sessionID: String
    let content: PickyComposerContent
    let apply: (PickyComposerContent) -> Void

    fileprivate func show(_ content: PickyComposerContent) {
        apply(content)
        commands.updateComposerDraft(content.text, sessionID: sessionID)
        commands.updateComposerAttachmentPaths(content.attachmentPaths, sessionID: sessionID)
    }
}

@MainActor
final class PickyComposerScheduledModel: ObservableObject {
    struct SendTimingMenu: Equatable {
        let options: [PickySendTimingOption]
        let isPluginInstalled: Bool
    }

    @Published private(set) var isPanelExpanded = false
    @Published private(set) var pendingDeleteRowID: String?
    @Published private(set) var editing: PickyScheduledMessageEdit?
    @Published private(set) var actionError: String?
    @Published private(set) var actionErrorRowID: String?
    @Published var isSendTimingMenuPresented = false
    @Published private(set) var sendTimingMenu: SendTimingMenu?
    @Published private(set) var isInstallingPlugin = false
    @Published private(set) var installError: String?
    /// Non-nil while the custom date/time screen replaces the timing list.
    @Published var customSendTime: PickyCustomSendTimeDraft?
    /// Held rows seen at the last reconcile; nil before the first one for this Pickle.
    private var lastHeldCount: Int?
    private var lastPresentation: PickyScheduledMessagesPresentation?
    /// The composer showing this model is off screen: a late answer must not write into its editor.
    private var isDetached = false

    /// The composer appeared. An edit begun before the card was closed goes on, since the draft it set aside is kept with it.
    func attach(commands: any PickySessionCommands, sessionID: String) {
        isDetached = false
        editing = commands.composerScheduledEdit(for: sessionID)
    }

    func detach() { isDetached = true }

    /// The stored edit changed without this model: a failed send joined the draft set aside, or a save came back refused.
    func sync(_ edit: PickyScheduledMessageEdit?, in composer: PickyScheduledEditComposer) {
        guard editing != edit else { return }
        editing = edit
        endLaterIfStillGone(composer)
    }

    /// An edit can come back after its message left the list for good, with no later list change to end it. A timed message
    /// is off the list only while agentd re-schedules it, so the edit gets that long.
    private func endLaterIfStillGone(_ composer: PickyScheduledEditComposer) {
        guard let edit = editing, let lastPresentation, lastPresentation.row(id: edit.id) == nil else { return }
        Task { [weak self] in
            try? await Task.sleep(for: Self.rescheduleAllowance)
            guard let self, !self.isDetached, self.editing?.id == edit.id, let presentation = self.lastPresentation else { return }
            self.reconcile(with: presentation, in: PickyScheduledEditComposer(
                commands: composer.commands, sessionID: composer.sessionID,
                content: PickyComposerContent(
                    text: composer.commands.persistedComposerDraft(for: composer.sessionID),
                    attachmentPaths: composer.commands.persistedComposerAttachmentPaths(for: composer.sessionID)),
                apply: composer.apply))
        }
    }

    private static let rescheduleAllowance: Duration = .seconds(2)

    func reset() {
        isPanelExpanded = false
        pendingDeleteRowID = nil
        editing = nil
        actionError = nil
        actionErrorRowID = nil
        isSendTimingMenuPresented = false
        sendTimingMenu = nil
        installError = nil
        customSendTime = nil
        lastHeldCount = nil
        lastPresentation = nil
    }

    func togglePanel() {
        isPanelExpanded.toggle()
        if !isPanelExpanded { pendingDeleteRowID = nil }
    }

    func cancelDelete() { pendingDeleteRowID = nil }

    /// Starting an edit moves the row's text into the editor.
    func handleRowAction(
        _ row: PickyScheduledMessageRow,
        action: PickyScheduledMessageAction,
        in composer: PickyScheduledEditComposer
    ) {
        let commands = composer.commands
        let sessionID = composer.sessionID
        actionError = nil
        actionErrorRowID = nil
        // Cron rows are read-only; the surface opens the calendar for them.
        guard row.kind != .cron else { return }
        switch action {
        case .openCalendar:
            return
        case .delete:
            pendingDeleteRowID = row.id
        case .edit:
            beginEdit(row, in: composer)
        case .sendNow:
            pendingDeleteRowID = nil
            run(rowID: row.id) {
                switch row.kind {
                case .followUp, .held:
                    try await commands.queueCommands.sendQueuedFollowUpNow(sessionID: sessionID, itemID: row.id)
                case .timed:
                    try await commands.queueCommands.sendScheduledMessageNow(sessionID: sessionID, scheduledID: row.id)
                case .cron:
                    break
                }
            }
        }
    }

    func confirmDelete(_ row: PickyScheduledMessageRow, in composer: PickyScheduledEditComposer) {
        let commands = composer.commands
        let sessionID = composer.sessionID
        pendingDeleteRowID = nil
        if editing?.id == row.id { cancelEdit(in: composer) }
        run(rowID: row.id) {
            switch row.kind {
            case .followUp, .held:
                try await commands.queueCommands.removeQueuedInput(sessionID: sessionID, itemID: row.id)
            case .timed:
                try await commands.queueCommands.cancelScheduledMessage(sessionID: sessionID, scheduledID: row.id)
            case .cron:
                break
            }
        }
    }

    /// Ends an edit whose row is gone: the Pickle took the follow-up, or the timer
    /// fired. What the edit changed or added stays in the composer so it can be sent
    /// as a new message, and the note says why the edit stopped.
    /// When the last row goes, the bar goes with it and the panel closes, so the
    /// next scheduled message brings the bar back collapsed.
    func reconcile(with presentation: PickyScheduledMessagesPresentation, in composer: PickyScheduledEditComposer) {
        lastPresentation = presentation
        // Held messages open the list when this Pickle's composer first sees them (opening the Pickle, or right after a stop
        // in it) and when a stop adds more; other changes to the list leave it as the user left it.
        if presentation.heldCount > (lastHeldCount ?? 0) { isPanelExpanded = true }
        lastHeldCount = presentation.heldCount
        if !presentation.isVisible {
            isPanelExpanded = false
            pendingDeleteRowID = nil
        }
        guard let editing, presentation.row(id: editing.id) == nil else { return }
        setEditing(nil, in: composer)
        let unsent = editing.unsent(of: composer.content)
        composer.show(unsent?.ahead(of: editing.restored) ?? editing.restored)
        actionErrorRowID = nil
        actionError = editing.sentNotice(hasUnsent: unsent != nil)
    }

    /// The edit outlives this model with the Pickle's draft: closing the card must not lose what the edit set aside.
    private func setEditing(_ edit: PickyScheduledMessageEdit?, in composer: PickyScheduledEditComposer) {
        editing = edit
        composer.commands.setComposerScheduledEdit(edit, sessionID: composer.sessionID)
    }

    func cancelEdit(in composer: PickyScheduledEditComposer) {
        guard let editing else { return }
        setEditing(nil, in: composer)
        composer.show(editing.restored)
    }

    /// Saving an edit replaces the pending message instead of sending a new one.
    /// Return saves the edit the way a messenger does: the composer goes back
    /// to the draft it had before the edit right away, and the row is updated
    /// when the daemon answers. Edit mode ends before the command starts, so a
    /// projection update that briefly drops the row mid-save (a timed message is
    /// cancelled and re-scheduled) cannot strand the typed text in the composer.
    /// A rejected save puts the edited content back and re-enters edit mode.
    /// Attachment chips go as file paths appended to the text, as in a send.
    func submitEdit(in composer: PickyScheduledEditComposer) {
        guard let editing else { return }
        let edited = composer.content
        let text = PickyComposerPolicy.submissionText(draft: edited.text, attachmentPaths: edited.attachmentPaths)
        guard !text.isEmpty else { return }
        let commands = composer.commands
        let sessionID = composer.sessionID
        actionError = nil
        actionErrorRowID = nil
        setEditing(nil, in: composer)
        composer.show(editing.restored)
        Task { [weak self] in
            do {
                switch editing.kind {
                case .followUp, .held:
                    try await commands.queueCommands.editQueuedFollowUp(sessionID: sessionID, itemID: editing.id, text: text)
                case .timed:
                    try await commands.queueCommands.editScheduledMessage(sessionID: sessionID, scheduledID: editing.id, text: text)
                case .cron:
                    break
                }
            } catch {
                let isGone = self?.isGone(editing, error: error) ?? Self.saysGone(error)
                let outcome = Self.takeBack(editing, edited: edited, error: error, isGone: isGone, in: composer)
                guard let self, !self.isDetached else {
                    // The card was closed meanwhile: whichever composer shows this Pickle now or next gets the content.
                    commands.replaceComposerContent(outcome.content, notice: outcome.notice, sessionID: sessionID)
                    return
                }
                self.sync(commands.composerScheduledEdit(for: sessionID), in: composer)
                self.actionErrorRowID = isGone ? nil : editing.id
                self.actionError = outcome.notice
                if let content = outcome.content { composer.show(content) }
            }
        }
    }

    /// Puts a save that did not land back into the Pickle's stored edit and draft. `content` is what its composer shows
    /// next; `nil` leaves it as it is.
    private static func takeBack(
        _ edit: PickyScheduledMessageEdit,
        edited: PickyComposerContent,
        error: Error,
        isGone: Bool,
        in composer: PickyScheduledEditComposer
    ) -> (content: PickyComposerContent?, notice: String) {
        let commands = composer.commands
        let sessionID = composer.sessionID
        var edit = edit
        if !(error is PickyCommandRejection) { edit.isUnconfirmed = true }
        let left = isGone ? edit.unsent(of: edited) : edited
        let notice = isGone ? edit.sentNotice(hasUnsent: left != nil) : message(for: error)
        // Another edit may have started meanwhile; never overwrite it. This one waits with the draft set aside for it.
        if var current = commands.composerScheduledEdit(for: sessionID) {
            if let left { current.restored = left.ahead(of: current.restored) }
            commands.setComposerScheduledEdit(current, sessionID: sessionID)
            return (nil, notice)
        }
        // The user may have gone on writing since the save cleared the editor.
        let draft = PickyComposerContent(
            text: commands.persistedComposerDraft(for: sessionID),
            attachmentPaths: commands.persistedComposerAttachmentPaths(for: sessionID)
        )
        if isGone { return (left?.ahead(of: draft), notice) }
        edit.restored = draft
        commands.setComposerScheduledEdit(edit, sessionID: sessionID)
        return (edited, notice)
    }

    /// The message went out while its save was on the way. A timed one may only be off the list until agentd puts it
    /// back after a failed save, so for that one agentd has to say that it is gone.
    private func isGone(_ edit: PickyScheduledMessageEdit, error: Error) -> Bool {
        guard !isDetached, let lastPresentation else { return Self.saysGone(error) && isDetached }
        return lastPresentation.row(id: edit.id) == nil && (edit.kind != .timed || Self.saysGone(error))
    }

    private static func saysGone(_ error: Error) -> Bool {
        (error as? PickyCommandRejection)?.event.code == "queueItemNotFound"
    }

    /// Error text the composer has to print itself. Row errors live inside the
    /// expanded panel; with the panel closed or the surface gone they would be
    /// invisible, and a failed edit or install would look like it worked.
    func composerVisibleError(isSurfaceVisible: Bool) -> String? {
        if let installError, !isSendTimingMenuPresented { return installError }
        guard let actionError else { return nil }
        return isSurfaceVisible && isPanelExpanded ? nil : actionError
    }

    func reportCommandFailure(_ error: Error) {
        actionErrorRowID = nil
        actionError = error.localizedDescription
    }

    func clearCommandFailure() {
        actionErrorRowID = nil
        actionError = nil
    }

    // MARK: - Send timing menu

    /// Snapshotting on open keeps the listed send times stable while the menu
    /// is on screen and keeps the package lookup off the typing path.
    func openSendTimingMenu(
        canSendAfterCurrentReply: Bool,
        carriesScreenContext: Bool = false,
        commands: any PickySessionCommands
    ) {
        sendTimingMenu = makeMenu(
            canSendAfterCurrentReply: canSendAfterCurrentReply,
            carriesScreenContext: carriesScreenContext,
            commands: commands
        )
        installError = nil
        customSendTime = nil
        isSendTimingMenuPresented = true
    }

    func openCustomSendTime(now: Date = Date(), calendar: Calendar = .current) {
        customSendTime = PickyCustomSendTimePolicy.makeDraft(
            now: now,
            calendar: calendar,
            locale: LocaleManager.nonisolatedEffectiveLocale
        )
    }

    func closeCustomSendTime() {
        customSendTime = nil
    }

    func installPlugin(
        canSendAfterCurrentReply: Bool,
        carriesScreenContext: Bool = false,
        commands: any PickySessionCommands
    ) {
        guard !isInstallingPlugin else { return }
        isInstallingPlugin = true
        installError = nil
        Task { [weak self] in
            defer { self?.isInstallingPlugin = false }
            do {
                try await commands.queueCommands.installScheduledSendPlugin()
                self?.sendTimingMenu = self?.makeMenu(
                    canSendAfterCurrentReply: canSendAfterCurrentReply,
                    carriesScreenContext: carriesScreenContext,
                    commands: commands
                )
            } catch {
                self?.installError = error.localizedDescription
            }
        }
    }

    private func makeMenu(
        canSendAfterCurrentReply: Bool,
        carriesScreenContext: Bool,
        commands: any PickySessionCommands
    ) -> SendTimingMenu {
        let isPluginInstalled = commands.queueCommands.isScheduledSendPluginInstalled()
        return SendTimingMenu(
            options: PickySendTimingPolicy.options(
                canSendAfterCurrentReply: canSendAfterCurrentReply,
                isPluginInstalled: isPluginInstalled,
                carriesScreenContext: carriesScreenContext
            ),
            isPluginInstalled: isPluginInstalled
        )
    }

    private func beginEdit(_ row: PickyScheduledMessageRow, in composer: PickyScheduledEditComposer) {
        pendingDeleteRowID = nil
        // Switching rows mid-edit keeps the original draft, not the content of the
        // row that is being abandoned.
        setEditing(PickyScheduledMessageEdit(
            id: row.id, kind: row.kind, originalText: row.text, restored: editing?.restored ?? composer.content
        ), in: composer)
        composer.show(PickyComposerContent(text: row.text))
    }

    /// agentd's own error text is English with a message id in it, so the refusals a user can meet get their own words.
    static func message(for error: Error) -> String {
        switch (error as? PickyCommandRejection)?.event.code {
        case "heldInputImagesMissing":
            // Refused rather than sent as words alone.
            return L10n.t("hud.scheduled.held.imagesMissing")
        case "queueItemNotFound":
            return L10n.t("hud.scheduled.alreadyHandled")
        case "queueItemBeingSent":
            return L10n.t("hud.scheduled.beingSent")
        default:
            return error.localizedDescription
        }
    }

    private func run(rowID: String, _ operation: @escaping () async throws -> Void) {
        Task { [weak self] in
            do {
                try await operation()
            } catch {
                self?.actionErrorRowID = rowID
                self?.actionError = Self.message(for: error)
            }
        }
    }
}
