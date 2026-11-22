//
//  PickyHubVirtualMeetingFlow.swift
//  Picky
//
//  The virtual meeting dialogs of the meetings page, one in the other's place: the start sheet, 상대 관리 opened from it, and the persona
//  editor and delete confirmation opened from that. Each goes back one step on its close button, Cancel, Esc, or a click outside, and
//  the start sheet comes back with what was written in it (the draft). A command answered after its dialog is gone says what happened
//  where the user can see it: in the dialog that took its place when that is one of these, else in the page's notice.
//

import Combine
import SwiftUI

@MainActor
final class PickyHubVirtualMeetingFlow {
    struct Environment {
        /// The way of talking and the persona the start sheet opens on.
        var remembered: () -> PickyVirtualMeetingSettings
        var remember: (PickyVirtualMeetingSettings) -> Void
        var handsFreeAvailable = PickyHubVirtualMeetingPresentation.handsFreeAvailable
        /// A conversation started: the page shows it.
        var started: (String) -> Void
        /// A failure no dialog of the flow is left to show.
        var notice: (String) -> Void
    }

    /// The id of a dialog this flow put up, kept to tell later whether it is still the one shown.
    private final class Shown {
        var id: UUID?
    }

    /// The persona editor last opened: which persona it changes (nil for a new one) and which dialog it is.
    private struct PendingEdit {
        let persona: PickyMeetingPersona?
        let shown: Shown
        let draft: PickyHubVirtualMeetingStartDraft
    }

    /// The delete confirmation on screen: which persona, whether its command runs, and which dialog it is.
    private struct PendingDelete {
        let persona: PickyMeetingPersona
        let progress: PickyHubVirtualMeetingDeleteProgress
        let shown: Shown
        let draft: PickyHubVirtualMeetingStartDraft
    }

    private let modalHost: PickyHubModalHost
    private let store: PickyMeetingStore
    private let environment: Environment
    private var pendingDelete: PendingDelete?
    private var pendingEdit: PendingEdit?

    init(modalHost: PickyHubModalHost, store: PickyMeetingStore, environment: Environment) {
        self.modalHost = modalHost
        self.store = store
        self.environment = environment
    }

    // MARK: - Start sheet

    /// Opens the start sheet, on the draft it had when 상대 관리 took its place, or on the choices the user started with last. A persona
    /// chosen in the draft and deleted in 상대 관리 meanwhile leaves the choice on Picky: the sheet was not on screen to see it go.
    @discardableResult
    func presentStart(_ existing: PickyHubVirtualMeetingStartDraft? = nil) -> PickyHubVirtualMeetingStartDraft {
        existing?.reconcile(with: store.personas)
        let draft = existing ?? PickyHubVirtualMeetingStartDraft(
            remembered: environment.remembered(), personas: store.personas, handsFreeAvailable: environment.handsFreeAvailable)
        let store = store
        let handsFreeAvailable = environment.handsFreeAvailable
        draft.sheetPresentationID = modalHost.present(width: 520, accessibilityLabel: L10n.t("hub.meetings.virtual.title")) {
            PickyHubMeetingPersonasReader(store: store) { personas in
                PickyHubVirtualMeetingStartSheet(
                    draft: draft,
                    personas: personas,
                    handsFreeAvailable: handsFreeAvailable,
                    onManagePersonas: { [self] in managePersonas(from: draft) },
                    onCancel: { [self] in modalHost.dismiss() },
                    onStart: { [self] arguments in start(arguments, draft: draft) }
                )
            }
        }
        return draft
    }

    /// "대화 시작". Success closes the sheet if it is still up (and nothing else the user opened since); a refusal is said in the sheet
    /// when it is up, and in the page's notice when it is not, so the reason is never written into a sheet nobody sees.
    func start(_ arguments: PickyHubVirtualMeetingPresentation.StartArguments, draft: PickyHubVirtualMeetingStartDraft) {
        guard !draft.isStarting else { return }
        draft.isStarting = true
        draft.failure = nil
        Task { @MainActor [self] in
            defer { draft.isStarting = false }
            do {
                let meeting = try await store.startVirtual(
                    title: arguments.title, personaID: arguments.personaID, persona: arguments.persona, savePersona: arguments.savePersona,
                    context: arguments.context, mode: arguments.mode)
                let remembered = PickyHubVirtualMeetingPresentation.rememberedChoice(arguments)
                if environment.remembered() != remembered { environment.remember(remembered) }
                modalHost.dismiss(ifPresenting: draft.sheetPresentationID)
                environment.started(meeting.id)
            } catch {
                let message = PickyHubMeetingsPresentation.errorMessage(error)
                // The sheet keeps the reason for when it comes back from 상대 관리.
                draft.failure = message
                if !isShown(draft.sheetPresentationID) { environment.notice(message) }
            }
        }
    }

    // MARK: - 상대 관리

    /// The start sheet's "상대 관리". Off while the start is on its way: the sheet has to be there to close once it goes through, and
    /// closing 상대 관리 would bring back the sheet of a conversation that already started.
    func managePersonas(from draft: PickyHubVirtualMeetingStartDraft) {
        guard !draft.isStarting else { return }
        draft.personaFailure = nil
        presentPersonaManager(returningTo: draft)
    }

    /// 상대 관리, in the start sheet's place; closing it brings the sheet back with what was written in it.
    func presentPersonaManager(returningTo draft: PickyHubVirtualMeetingStartDraft) {
        let store = store
        draft.managerPresentationID = modalHost.present(
            width: 520, accessibilityLabel: L10n.t("hub.meetings.virtual.personas.title"),
            onRequestDismiss: { [self] in presentStart(draft) }
        ) {
            PickyHubMeetingPersonasReader(store: store) { personas in
                PickyHubVirtualMeetingDraftReader(draft: draft) { draft in
                    PickyHubMeetingPersonaManagerSheet(
                        personas: personas,
                        failure: draft.personaFailure,
                        onEdit: { [self] persona in presentPersonaEditor(persona, returningTo: draft) },
                        onDelete: { [self] persona in presentPersonaDelete(persona, returningTo: draft) },
                        onAdd: { [self] in presentPersonaEditor(nil, returningTo: draft) },
                        onClose: { [self] in presentStart(draft) }
                    )
                }
            }
        }
    }

    /// The persona editor, in 상대 관리's place.
    func presentPersonaEditor(_ persona: PickyMeetingPersona?, returningTo draft: PickyHubVirtualMeetingStartDraft) {
        draft.personaFailure = nil
        let shown = Shown()
        pendingEdit = PendingEdit(persona: persona, shown: shown, draft: draft)
        let back: () -> Void = { [self] in presentPersonaManager(returningTo: draft) }
        shown.id = modalHost.present(
            width: 520,
            accessibilityLabel: L10n.t(persona == nil ? "hub.meetings.virtual.persona.new.title" : "hub.meetings.virtual.persona.edit.title"),
            onRequestDismiss: back
        ) {
            PickyHubMeetingPersonaEditorSheet(
                persona: persona,
                onCancel: back,
                onSave: { [self] input in await saveEditedPersona(input) },
                onDelete: persona.map { persona in { [self] in presentPersonaDelete(persona, returningTo: draft) } }
            )
        }
    }

    /// The editor's "저장". Back in 상대 관리 when the editor is still up. A failure is said by the editor while it is up; once it was left
    /// (Esc back to 상대 관리), in 상대 관리, or on the page when that is gone too.
    func saveEditedPersona(_ input: PickyMeetingPersonaInput) async -> Bool {
        guard let pending = pendingEdit else { return false }
        let shown = pending.shown, draft = pending.draft
        do {
            _ = try await store.savePersona(input, personaID: pending.persona?.id)
            if isShown(shown.id) { presentPersonaManager(returningTo: draft) }
            return true
        } catch {
            if !isShown(shown.id) {
                let failure = L10n.t("hub.meetings.virtual.persona.saveFailed")
                draft.personaFailure = failure
                if !isShown(draft.managerPresentationID) { environment.notice(failure) }
            }
            return false
        }
    }

    /// The delete confirmation, in 상대 관리's place. While the command runs its button says so and takes no second press, and Esc and a
    /// click outside do nothing, as its Cancel is off.
    func presentPersonaDelete(_ persona: PickyMeetingPersona, returningTo draft: PickyHubVirtualMeetingStartDraft) {
        draft.personaFailure = nil
        let shown = Shown()
        let progress = PickyHubVirtualMeetingDeleteProgress()
        pendingDelete = PendingDelete(persona: persona, progress: progress, shown: shown, draft: draft)
        let back: () -> Void = { [self] in presentPersonaManager(returningTo: draft) }
        shown.id = modalHost.present(
            width: 420, accessibilityLabel: L10n.t("hub.meetings.virtual.persona.delete.confirm.title", persona.name),
            onRequestDismiss: { if !progress.isDeleting { back() } }
        ) {
            PickyHubVirtualMeetingDeleteProgressReader(progress: progress) { isDeleting in
                PickyHubMeetingPersonaDeleteDialog(
                    persona: persona,
                    isBusy: isDeleting,
                    onCancel: back,
                    onConfirm: { [self] in confirmDelete() }
                )
            }
        }
    }

    /// The confirmation's "삭제". Back in 상대 관리 once the Host answered, if the confirmation is still up; a failure is said there.
    func confirmDelete() {
        guard let pending = pendingDelete, !pending.progress.isDeleting else { return }
        let persona = pending.persona, progress = pending.progress, shown = pending.shown, draft = pending.draft
        progress.isDeleting = true
        Task { @MainActor [self] in
            defer { progress.isDeleting = false }
            var failure: String?
            do {
                _ = try await store.deletePersona(persona.id)
            } catch {
                failure = PickyHubMeetingsPresentation.errorMessage(error)
            }
            draft.personaFailure = failure
            if isShown(shown.id) {
                presentPersonaManager(returningTo: draft)
            } else if let failure, !isShown(draft.managerPresentationID) {
                environment.notice(failure)
            }
        }
    }

    private func isShown(_ id: UUID?) -> Bool {
        id != nil && modalHost.presentationID == id
    }
}

/// Whether a persona is being deleted, for the confirmation's button.
@MainActor
final class PickyHubVirtualMeetingDeleteProgress: ObservableObject {
    nonisolated deinit {}

    @Published var isDeleting = false
}

/// The store's personas as they change, for a dialog the modal host holds: its content is made once, so it reads them here.
struct PickyHubMeetingPersonasReader<Content: View>: View {
    @ObservedObject var store: PickyMeetingStore
    @ViewBuilder let content: ([PickyMeetingPersona]) -> Content

    var body: some View { content(store.personas) }
}

private struct PickyHubVirtualMeetingDraftReader<Content: View>: View {
    @ObservedObject var draft: PickyHubVirtualMeetingStartDraft
    @ViewBuilder let content: (PickyHubVirtualMeetingStartDraft) -> Content

    var body: some View { content(draft) }
}

private struct PickyHubVirtualMeetingDeleteProgressReader<Content: View>: View {
    @ObservedObject var progress: PickyHubVirtualMeetingDeleteProgress
    @ViewBuilder let content: (Bool) -> Content

    var body: some View { content(progress.isDeleting) }
}
