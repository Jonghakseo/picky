//
//  PickyMeetingHubVirtualFlowTests.swift
//  PickyTests
//
//  The virtual meeting dialogs of the Hub's meetings page, as the user moves between them: Esc or a click outside 상대 관리, the persona
//  editor, or the delete confirmation goes back one step and the start sheet comes back with what was written in it; a refusal that
//  arrives after the start sheet closed is said on the page; a success closes the start sheet and nothing the user opened since; a
//  delete goes once however often it is pressed, and its failure is said in 상대 관리. The modal host is real (nothing is drawn);
//  the Host is played by the test.
//

import Foundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyMeetingHubVirtualFlowTests {
    private final class Sent {
        var commands: [PickyCommandEnvelope] = []
    }

    private final class Page {
        var notices: [String] = []
        var started: [String] = []
        var remembered = PickyVirtualMeetingSettings()
    }

    @MainActor
    private struct Rig {
        let flow: PickyHubVirtualMeetingFlow
        let host: PickyHubModalHost
        let store: PickyMeetingStore
        let sent: Sent
        let page: Page

        var shown: String? { host.presentation?.accessibilityLabel }
    }

    private let persona = PickyMeetingPersona(id: "p1", name: "면접관", description: "꼬리 질문을 해요.", createdAt: Date(timeIntervalSince1970: 0))

    private func makeRig() -> Rig {
        let sent = Sent()
        let page = Page()
        let store = PickyMeetingStore(environment: .init(
            send: { sent.commands.append($0) }, log: { _ in }, commandTimeout: .seconds(30), personaSeeds: { [] }))
        store.apply(PickyMeetingsSnapshot(
            revision: 1, meetings: [], settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple), personas: [persona]))
        let host = PickyHubModalHost()
        let flow = PickyHubVirtualMeetingFlow(modalHost: host, store: store, environment: .init(
            remembered: { page.remembered }, remember: { page.remembered = $0 }, handsFreeAvailable: true,
            started: { page.started.append($0) }, notice: { page.notices.append($0) }))
        return Rig(flow: flow, host: host, store: store, sent: sent, page: page)
    }

    private var startTitle: String { L10n.t("hub.meetings.virtual.title") }
    private var managerTitle: String { L10n.t("hub.meetings.virtual.personas.title") }

    private func nextCommand(_ rig: Rig, _ type: PickyCommandType) async throws -> PickyCommandEnvelope {
        for _ in 0..<200 {
            await rig.store.settleForTesting()
            if let command = rig.sent.commands.first(where: { $0.type == type }) { return command }
            try await Task.sleep(for: .milliseconds(5))
        }
        throw Failure.nothingSent
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<200 where !condition() {
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    private enum Failure: Error { case nothingSent }

    private func arguments() -> PickyHubVirtualMeetingPresentation.StartArguments {
        .init(title: "모의면접", personaID: nil, persona: nil, savePersona: false, context: nil, mode: .pushToTalk)
    }

    @Test func escFromEachPersonaDialogGoesBackAndTheSheetKeepsWhatWasWritten() {
        let rig = makeRig()
        let draft = rig.flow.presentStart()
        draft.agenda = "모의면접"
        draft.context = "채용 공고 링크"

        rig.flow.presentPersonaManager(returningTo: draft)
        rig.flow.presentPersonaEditor(persona, returningTo: draft)
        rig.host.requestDismiss()
        #expect(rig.shown == managerTitle)

        rig.flow.presentPersonaDelete(persona, returningTo: draft)
        rig.host.requestDismiss()
        #expect(rig.shown == managerTitle)

        rig.host.requestDismiss()
        #expect(rig.shown == startTitle)
        #expect(rig.host.presentationID == draft.sheetPresentationID)
        #expect(draft.agenda == "모의면접" && draft.context == "채용 공고 링크")

        // The start sheet itself closes on Esc.
        rig.host.requestDismiss()
        #expect(!rig.host.isPresenting)
    }

    @Test func aRefusalAfterTheSheetClosedIsSaidOnThePage() async throws {
        let rig = makeRig()
        let draft = rig.flow.presentStart()
        rig.flow.start(arguments(), draft: draft)
        rig.flow.start(arguments(), draft: draft)
        let command = try await nextCommand(rig, .startVirtualMeeting)
        rig.host.requestDismiss()

        #expect(rig.store.handleError(commandID: command.id, code: "meetingRecordingBusy", message: "Another meeting is recording."))
        try await waitUntil { !draft.isStarting }
        #expect(rig.sent.commands.filter { $0.type == .startVirtualMeeting }.count == 1)
        #expect(rig.page.notices == [L10n.t("hub.meetings.error.recordingBusy")])
        #expect(rig.page.started.isEmpty)
    }

    @Test func aRefusalWhileTheSheetIsUpIsSaidInTheSheet() async throws {
        let rig = makeRig()
        let draft = rig.flow.presentStart()
        rig.flow.start(arguments(), draft: draft)
        let command = try await nextCommand(rig, .startVirtualMeeting)
        #expect(rig.store.handleError(commandID: command.id, code: "meetingRecordingBusy", message: "Another meeting is recording."))
        try await waitUntil { !draft.isStarting }
        #expect(draft.failure == L10n.t("hub.meetings.error.recordingBusy"))
        #expect(rig.page.notices.isEmpty && rig.shown == startTitle)
    }

    @Test func aStartThatGoesThroughClosesTheSheetButNotADialogOpenedSince() async throws {
        let rig = makeRig()
        let draft = rig.flow.presentStart()
        rig.flow.start(arguments(), draft: draft)
        let command = try await nextCommand(rig, .startVirtualMeeting)
        rig.host.requestDismiss()
        rig.host.present(accessibilityLabel: "Other dialog") { EmptyView() }

        let meeting = PickyMeetingSummary(
            id: "v1", title: "모의면접", source: .virtual, status: .recording, virtual: PickyMeetingVirtual(personaName: "Picky", mode: .pushToTalk),
            createdAt: Date(timeIntervalSince1970: 0))
        rig.store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: PickyMeetingDetail(summary: meeting))))
        try await waitUntil { !rig.page.started.isEmpty }
        #expect(rig.page.started == ["v1"])
        #expect(rig.shown == "Other dialog")
    }

    /// The start sheet was not on screen while its persona was deleted in 상대 관리: it comes back on Picky, and the start it would
    /// send talks as Picky, matching the chip that is selected.
    @Test func theSheetComesBackOnPickyWhenItsPersonaWasDeletedMeanwhile() async throws {
        let rig = makeRig()
        rig.page.remembered = PickyVirtualMeetingSettings(personaID: persona.id, mode: .pushToTalk)
        let draft = rig.flow.presentStart()
        #expect(draft.choice == .saved(persona.id))
        rig.flow.presentPersonaManager(returningTo: draft)
        rig.store.apply(PickyMeetingsSnapshot(
            revision: 2, meetings: [], settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple), personas: []))

        rig.host.requestDismiss()
        #expect(rig.shown == startTitle)
        #expect(draft.choice == .picky)
    }

    /// "상대 관리" waits while the start is on its way: the sheet has to be there to close once it goes through.
    @Test func thePersonaManagerDoesNotOpenWhileTheStartIsOnItsWay() async throws {
        let rig = makeRig()
        let draft = rig.flow.presentStart()
        rig.flow.start(arguments(), draft: draft)
        _ = try await nextCommand(rig, .startVirtualMeeting)
        #expect(draft.isStarting)
        rig.flow.managePersonas(from: draft)
        #expect(rig.shown == startTitle)
    }

    /// A save answered after the editor was left (Esc back to 상대 관리) is not lost: 상대 관리 says it failed.
    @Test func aSaveThatFailsAfterTheEditorClosedIsSaidInThePersonaList() async throws {
        let rig = makeRig()
        let draft = rig.flow.presentStart()
        rig.flow.presentPersonaManager(returningTo: draft)
        rig.flow.presentPersonaEditor(persona, returningTo: draft)
        let saving = Task { await rig.flow.saveEditedPersona(PickyMeetingPersonaInput(name: "면접관", description: "꼬리 질문을 해요.")) }
        let command = try await nextCommand(rig, .saveMeetingPersona)
        rig.host.requestDismiss()
        #expect(rig.shown == managerTitle)

        #expect(rig.store.handleError(commandID: command.id, code: "meetingsUnavailable", message: "The meetings store is unavailable."))
        #expect(await saving.value == false)
        #expect(draft.personaFailure == L10n.t("hub.meetings.virtual.persona.saveFailed"))
        #expect(rig.page.notices.isEmpty)
    }

    /// While a delete runs its Cancel is off, and Esc or a click outside does not go back either.
    @Test func escDoesNothingWhileADeleteRuns() async throws {
        let rig = makeRig()
        let draft = rig.flow.presentStart()
        rig.flow.presentPersonaManager(returningTo: draft)
        rig.flow.presentPersonaDelete(persona, returningTo: draft)
        let confirmation = rig.shown
        rig.flow.confirmDelete()
        let command = try await nextCommand(rig, .deleteMeetingPersona)
        rig.host.requestDismiss()
        #expect(rig.shown == confirmation)

        #expect(rig.store.handleError(commandID: command.id, code: "meetingsUnavailable", message: "The meetings store is unavailable."))
        try await waitUntil { rig.shown == managerTitle }
        #expect(rig.shown == managerTitle)
    }

    @Test func aDeleteGoesOnceAndItsFailureIsSaidInThePersonaList() async throws {
        let rig = makeRig()
        let draft = rig.flow.presentStart()
        rig.flow.presentPersonaManager(returningTo: draft)
        rig.flow.presentPersonaDelete(persona, returningTo: draft)
        // The confirmation's button, pressed twice before the Host answers.
        rig.flow.confirmDelete()
        rig.flow.confirmDelete()
        let command = try await nextCommand(rig, .deleteMeetingPersona)
        await rig.store.settleForTesting()
        #expect(rig.sent.commands.filter { $0.type == .deleteMeetingPersona }.count == 1)

        #expect(rig.store.handleError(commandID: command.id, code: "meetingsUnavailable", message: "The meetings store is unavailable."))
        try await waitUntil { rig.shown == managerTitle }
        #expect(rig.shown == managerTitle)
        #expect(draft.personaFailure == L10n.t("hub.meetings.error.unavailable"))
        #expect(rig.page.notices.isEmpty)
    }
}
