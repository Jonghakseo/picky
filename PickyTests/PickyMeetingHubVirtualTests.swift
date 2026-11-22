//
//  PickyMeetingHubVirtualTests.swift
//  PickyTests
//
//  What the Hub's meetings page offers and says for a virtual meeting: when the start sheet can send and what it sends, which choices
//  the next sheet opens on, the list line, and which of a meeting's actions a conversation has (continue) and has not (transcribing
//  again, the speaker count, the calendar event). docs/virtual-meeting-implementation.md 6.4.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingHubVirtualTests {
    private typealias Presentation = PickyHubVirtualMeetingPresentation

    private let personas = [
        PickyMeetingPersona(id: "devil", name: "악마의 대변인", description: "내 주장의 반대편에서 근거를 요구해요.", createdAt: Date(timeIntervalSince1970: 0)),
        PickyMeetingPersona(id: "cfo", name: "깐깐한 CFO", description: "   ", createdAt: Date(timeIntervalSince1970: 0)),
    ]

    private func meeting(_ status: PickyMeetingStatus, source: PickyMeetingSource = .virtual, run: String? = "run-v1", bytes: Int = 1_000, durationMs: Int? = 1_085_000) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: "v1", title: "가격 인상 가설 검증", source: source, status: status, durationMs: durationMs, visibleRunId: run,
            transcriber: source == .virtual ? PickyMeetingTranscriber.virtual : PickyMeetingTranscriber.apple,
            actionCounts: PickyMeetingActionCounts(total: 2, open: 2),
            virtual: source == .virtual ? PickyMeetingVirtual(personaName: "악마의 대변인", mode: .handsFree) : nil,
            bytes: bytes, createdAt: Date(timeIntervalSince1970: 0))
    }

    private func arguments(
        agenda: String = "가격을 올려도 될까", choice: Presentation.PersonaChoice = .picky, description: String = "", saves: Bool = false, name: String = "",
        context: String = "", mode: PickyMeetingTalkMode = .pushToTalk, handsFree: Bool = true
    ) -> Presentation.StartArguments? {
        Presentation.startArguments(
            agenda: agenda, choice: choice, customDescription: description, savesCustom: saves, customName: name, context: context, mode: mode,
            personas: personas, handsFreeAvailable: handsFree)
    }

    // MARK: - Start sheet

    @Test func theAgendaAloneStartsATalkWithPickyAsItself() {
        #expect(arguments() == Presentation.StartArguments(title: "가격을 올려도 될까", personaID: nil, persona: nil, savePersona: false, context: nil, mode: .pushToTalk))
        #expect(arguments(agenda: "  \n ") == nil)
        #expect(arguments(agenda: String(repeating: "가", count: 301)) == nil)
        // A line break typed into the agenda does not become part of the meeting's title.
        #expect(arguments(agenda: " 가격\n인상 ")?.title == "가격 인상")
    }

    @Test func aSavedPersonaIsSentByIdAndOneThatLeftTheListTalksAsPicky() {
        #expect(arguments(choice: .saved("devil"))?.personaID == "devil")
        let gone = arguments(choice: .saved("deleted"))
        #expect(gone?.personaID == nil && gone?.persona == nil)
    }

    @Test func aWrittenPersonaNeedsItsDescriptionAndANameOnlyWhenItIsKept() {
        #expect(arguments(choice: .custom) == nil)
        let once = arguments(choice: .custom, description: " 숫자와 현금흐름만 본다. ")
        // A persona written for this talk only is named "상대", so the transcript does not call it Picky.
        #expect(once?.persona == PickyMeetingPersonaInput(name: L10n.t("hub.meetings.virtual.persona.oneTimeName"), description: "숫자와 현금흐름만 본다.")
            && once?.savePersona == false)
        #expect(arguments(choice: .custom, description: "숫자만 본다.", saves: true) == nil)
        let kept = arguments(choice: .custom, description: "숫자만 본다.", saves: true, name: " 깐깐한 CFO ")
        #expect(kept?.persona?.name == "깐깐한 CFO" && kept?.savePersona == true)
        // A name typed while saving is off is not sent: the persona is for this talk only.
        #expect(arguments(choice: .custom, description: "숫자만 본다.", saves: false, name: "깐깐한 CFO")?.persona?.name
            == L10n.t("hub.meetings.virtual.persona.oneTimeName"))
    }

    @Test func theContextIsSentTrimmedAndAMacWithoutHandsFreeTalksByPushToTalk() {
        #expect(arguments(context: "  지난 분기 인터뷰 10건\n https://example.com  ")?.context == "지난 분기 인터뷰 10건\n https://example.com")
        #expect(arguments(context: String(repeating: "가", count: 4_001)) == nil)
        #expect(arguments(mode: .handsFree)?.mode == .handsFree)
        #expect(arguments(mode: .handsFree, handsFree: false)?.mode == .pushToTalk)
        #expect(Presentation.modeHint(.handsFree, handsFreeAvailable: false) == L10n.t("hub.meetings.virtual.sheet.mode.unavailable"))
    }

    /// The next sheet opens on what the user started with last: a saved persona while it exists, else Picky; a one-time persona is
    /// not remembered.
    @Test func theSheetOpensOnTheLastChoicesThatStillExist() {
        #expect(Presentation.initialChoice(lastPersonaID: "devil", personas: personas) == .saved("devil"))
        #expect(Presentation.initialChoice(lastPersonaID: "deleted", personas: personas) == .picky)
        #expect(Presentation.initialChoice(lastPersonaID: nil, personas: personas) == .picky)
        #expect(Presentation.initialMode(last: .handsFree, handsFreeAvailable: true) == .handsFree)
        #expect(Presentation.initialMode(last: .handsFree, handsFreeAvailable: false) == .pushToTalk)

        let once = arguments(choice: .custom, description: "숫자만 본다.", mode: .handsFree)!
        #expect(Presentation.rememberedChoice(once) == PickyVirtualMeetingSettings(personaID: nil, mode: .handsFree))
        let saved = arguments(choice: .saved("devil"))!
        #expect(Presentation.rememberedChoice(saved) == PickyVirtualMeetingSettings(personaID: "devil", mode: .pushToTalk))
    }

    @Test func theLastChoicesSurviveTheSettingsFileAndAnOlderFileOpensOnTheDefaults() throws {
        var settings = PickySettings.defaults(seedDefaultWorkspace: false)
        #expect(settings.virtualMeeting == .defaults)
        settings.virtualMeeting = PickyVirtualMeetingSettings(personaID: "devil", mode: .handsFree)
        let encoded = try JSONEncoder().encode(settings)
        #expect(try JSONDecoder().decode(PickySettings.self, from: encoded).virtualMeeting == PickyVirtualMeetingSettings(personaID: "devil", mode: .handsFree))
        var file = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        file.removeValue(forKey: "virtualMeeting")
        #expect(try JSONDecoder().decode(PickySettings.self, from: JSONSerialization.data(withJSONObject: file)).virtualMeeting == .defaults)
    }

    @Test func aDraftWhosePersonaWasDeletedInTheManagerGoesBackToPicky() {
        let draft = PickyHubVirtualMeetingStartDraft(
            remembered: PickyVirtualMeetingSettings(personaID: "devil", mode: .pushToTalk), personas: personas, handsFreeAvailable: true)
        #expect(draft.choice == .saved("devil"))
        draft.reconcile(with: personas)
        #expect(draft.choice == .saved("devil"))
        draft.reconcile(with: [personas[1]])
        #expect(draft.choice == .picky)
    }

    @Test func theLineUnderTheChipsSaysWhatTheChoiceIsLike() {
        #expect(Presentation.choiceLine(.picky, personas: personas) == L10n.t("hub.meetings.virtual.persona.picky.line"))
        #expect(Presentation.choiceLine(.saved("devil"), personas: personas) == "내 주장의 반대편에서 근거를 요구해요.")
        // A persona with no description has nothing to say, and a written one shows its own field instead.
        #expect(Presentation.choiceLine(.saved("cfo"), personas: personas) == nil)
        #expect(Presentation.choiceLine(.custom, personas: personas) == nil)
    }

    @Test func aPersonaIsSavedOnlyWithANameAndADescriptionWithinTheHostsLimits() {
        #expect(Presentation.personaInput(name: " 면접관 ", description: " 꼬리 질문 ", opens: .me, feedback: " 답변별 평가 ")
            == PickyMeetingPersonaInput(name: "면접관", description: "꼬리 질문", opens: .me, feedback: "답변별 평가"))
        #expect(Presentation.personaInput(name: "", description: "꼬리 질문", opens: .persona, feedback: "") == nil)
        #expect(Presentation.personaInput(name: "면접관", description: " ", opens: .persona, feedback: "") == nil)
        #expect(Presentation.personaInput(name: String(repeating: "가", count: 61), description: "설명", opens: .persona, feedback: "") == nil)
        #expect(Presentation.personaInput(name: "면접관", description: "설명", opens: .persona, feedback: String(repeating: "가", count: 1_001)) == nil)
    }

    // MARK: - List, header, and what the detail offers

    @Test func theListLineNamesTheOtherSideFirst() {
        let persona = "악마의 대변인"
        #expect(PickyHubMeetingsPresentation.rowMeta(meeting(.recording)) == "\(persona) · \(L10n.t("hub.meetings.virtual.status.talking"))")
        #expect(PickyHubMeetingsPresentation.rowMeta(meeting(.paused)) == "\(persona) · \(L10n.t("hub.meetings.virtual.status.paused"))")
        #expect(PickyHubMeetingsPresentation.rowMeta(meeting(.ready)) == [
            persona, PickyHubMeetingsPresentation.durationText(milliseconds: 1_085_000),
            PickyHubMeetingsPresentation.actionProgressText(PickyMeetingActionCounts(total: 2, open: 2)),
        ].joined(separator: " · "))
        #expect(PickyHubMeetingsPresentation.rowMeta(meeting(.summarizing)) == "\(persona) · \(L10n.t("hub.meetings.status.summarizing"))")
        // From the end of the talk until the recording's files arrive the Host says `transcribing`; nothing is transcribed.
        #expect(PickyHubMeetingsPresentation.rowMeta(meeting(.transcribing)) == "\(persona) · \(L10n.t("hub.meetings.status.summarizing"))")
        // A virtual meeting from a Host that sent no persona name talks with Picky.
        let unnamed = PickyMeetingSummary(id: "v2", title: "주제", source: .virtual, status: .recording, createdAt: Date(timeIntervalSince1970: 0))
        #expect(PickyHubMeetingsPresentation.rowMeta(unnamed).hasPrefix("Picky · "))
    }

    @Test func aFinishedConversationContinuesAndNothingOfAHeardMeetingIsOffered() {
        let ready = meeting(.ready)
        let detail = PickyMeetingDetail(summary: ready, audio: [PickyMeetingAudioFile(role: .mic, path: "/m/mic.m4a", bytes: 1_000)])
        #expect(Presentation.canContinue(ready) && Presentation.canContinue(meeting(.failed)))
        #expect(!Presentation.canContinue(meeting(.recording)) && !Presentation.canContinue(meeting(.summarizing)))
        #expect(!Presentation.canContinue(meeting(.ready, source: .recorded)))
        #expect(!PickyHubMeetingsPresentation.canTranscribeAgain(ready, detail: detail))
        #expect(!PickyHubMeetingsPresentation.showsSpeakerCount(ready, detail: detail))
        #expect(!PickyHubMeetingsPresentation.canEditEvent(ready))
        #expect(PickyHubMeetingsPresentation.canSummarizeAgain(ready))
        // A failed conversation retries its notes from the transcript; with none there is nothing to transcribe, so no retry.
        #expect(PickyHubMeetingsPresentation.retry(for: meeting(.failed)) == .summarize)
        #expect(PickyHubMeetingsPresentation.retry(for: meeting(.failed, run: nil)) == nil)
        #expect(PickyHubMeetingsPresentation.retry(for: meeting(.failed, source: .recorded, run: nil)) == .retranscribe)
    }

    @Test func theDetailSaysWithWhomAndHowAndWhenTheConversationPausedItself() {
        let header = Presentation.headerMeta(meeting(.ready))
        #expect(header.hasSuffix(" · 악마의 대변인 · \(L10n.t("hub.meetings.virtual.mode.handsFree"))"))
        let silent = PickyMeetingSummary(
            id: "v1", title: "주제", source: .virtual, status: .paused, virtual: PickyMeetingVirtual(personaName: "Picky", mode: .handsFree, pausedBySilence: true),
            createdAt: Date(timeIntervalSince1970: 0))
        #expect(Presentation.banner(silent) == L10n.t("hub.meetings.virtual.banner.pausedBySilence"))
        #expect(Presentation.banner(meeting(.paused)) == L10n.t("hub.meetings.virtual.banner.paused"))
        #expect(Presentation.banner(meeting(.ready)) == nil)
        #expect(Presentation.banner(meeting(.transcribing)) == L10n.t("hub.meetings.banner.summarizing"))
    }

    @Test func theInfoTabSaysWhoWroteTheTranscriptAndWhatWasRecorded() {
        #expect(Presentation.transcriberValue(.handsFree) == L10n.t("hub.meetings.virtual.info.transcriber.apple"))
        #expect(Presentation.transcriberValue(.pushToTalk) == L10n.t("hub.meetings.virtual.info.transcriber.voiceInput"))
        #expect(Presentation.recordingValue(bytes: 0) == L10n.t("hub.meetings.info.size.none"))
        #expect(Presentation.recordingValue(bytes: 9_856_000) == L10n.t("hub.meetings.virtual.info.recording.value", PickyHubMeetingsPresentation.sizeText(9_856_000)))
        #expect(PickyHubMeetingsPresentation.transcriberName(PickyMeetingTranscriber.virtual) == L10n.t("hub.meetings.virtual.transcriber"))
    }

    // MARK: - Limits, empty notes, failures

    /// A box over the Host's limit turns the start button off, and the line under it says why with the numbers; nothing shows while
    /// the words fit.
    @Test func aBoxOverItsLimitSaysWhyTheButtonIsOff() {
        let agenda = String(repeating: "가", count: Presentation.titleMaxLength + 1)
        #expect(arguments(agenda: agenda) == nil)
        #expect(Presentation.tooLong(agenda, .agenda) == L10n.t("hub.meetings.virtual.sheet.tooLong", Int64(300), Int64(301)))
        #expect(Presentation.tooLong(String(agenda.dropLast()), .agenda) == nil)

        let context = String(repeating: "a", count: Presentation.contextMaxLength + 5)
        #expect(arguments(context: context) == nil)
        #expect(Presentation.tooLong("  " + context + "\n", .context) == L10n.t("hub.meetings.virtual.sheet.tooLong", Int64(4000), Int64(4005)))

        let description = String(repeating: "b", count: PickyMeetingPersonaLimits.descriptionMaxLength + 1)
        #expect(arguments(choice: .custom, description: description) == nil)
        #expect(Presentation.tooLong(description, .personaDescription) != nil)

        let name = String(repeating: "c", count: PickyMeetingPersonaLimits.nameMaxLength + 1)
        #expect(arguments(choice: .custom, description: "설명", saves: true, name: name) == nil)
        #expect(Presentation.tooLong(name, .personaName) != nil)

        // The persona editor: the same boxes, and the feedback.
        let feedback = String(repeating: "d", count: PickyMeetingPersonaLimits.feedbackMaxLength + 1)
        #expect(Presentation.personaInput(name: "면접관", description: "설명", opens: .persona, feedback: feedback) == nil)
        #expect(Presentation.tooLong(feedback, .personaFeedback) != nil)
    }

    /// The Host's limits count UTF-16 code units (zod's `.max`), so an emoji counts as two: the sheet counts the same way, in its check
    /// and in the numbers it shows.
    @Test func lengthsAreCountedAsTheHostCountsThem() {
        let emoji = "👍"
        let agenda = String(repeating: emoji, count: Presentation.titleMaxLength / 2) + "가"
        #expect(agenda.count == 151)
        #expect(arguments(agenda: agenda) == nil)
        #expect(Presentation.tooLong(agenda, .agenda) == L10n.t("hub.meetings.virtual.sheet.tooLong", Int64(300), Int64(301)))
        #expect(arguments(agenda: String(agenda.dropLast())) != nil)

        let name = String(repeating: emoji, count: PickyMeetingPersonaLimits.nameMaxLength / 2 + 1)
        #expect(arguments(choice: .custom, description: "설명", saves: true, name: name) == nil)
        #expect(Presentation.personaInput(name: name, description: "설명", opens: .persona, feedback: "") == nil)
        let description = String(repeating: emoji, count: PickyMeetingPersonaLimits.descriptionMaxLength / 2 + 1)
        #expect(arguments(choice: .custom, description: description) == nil)
        let feedback = String(repeating: emoji, count: PickyMeetingPersonaLimits.feedbackMaxLength / 2 + 1)
        #expect(Presentation.personaInput(name: "면접관", description: "설명", opens: .persona, feedback: feedback) == nil)
        #expect(Presentation.tooLong(feedback, .personaFeedback) != nil)
    }

    /// The Host keeps 50 personas and refuses a new one past that: "새 상대" and keeping a written persona are off, with the reason,
    /// and a written persona still talks once without being kept.
    @Test func aFullPersonaListTakesNoNewOneAndSaysWhy() {
        let full = (0..<Presentation.personaMaxCount).map {
            PickyMeetingPersona(id: "p\($0)", name: "상대 \($0)", description: "설명", createdAt: Date(timeIntervalSince1970: 0))
        }
        #expect(Presentation.personaLimitReached(full))
        #expect(Presentation.personaLimitLine(full) == L10n.t("hub.meetings.virtual.personas.limit", Int64(50)))
        #expect(!Presentation.personaLimitReached(Array(full.dropLast())))
        #expect(Presentation.personaLimitLine(Array(full.dropLast())) == nil)

        let once = Presentation.startArguments(
            agenda: "모의면접", choice: .custom, customDescription: "꼬리 질문을 한다.", savesCustom: true, customName: "면접관", context: "",
            mode: .pushToTalk, personas: full, handsFreeAvailable: true)
        #expect(once?.savePersona == false)
        #expect(once?.persona?.name == L10n.t("hub.meetings.virtual.persona.oneTimeName"))
    }

    @Test func aConversationWithoutNotesSaysTheUserSaidNothing() {
        #expect(Presentation.emptyNotesKey(meeting(.ready)) == "hub.meetings.virtual.notes.empty")
        #expect(Presentation.emptyNotesKey(meeting(.ready, source: .recorded)) == "hub.meetings.notes.empty")
    }

    /// A virtual meeting that could not start never asks to record or transcribe again, and the reasons only a conversation has get a
    /// sentence of their own instead of the general line.
    @Test func aConversationThatCouldNotStartSaysWhyInTheConversationsWords() {
        func banner(_ error: Error, source: PickyMeetingSource = .virtual) -> String? {
            let failed = PickyMeetingSummary(
                id: "v1", title: "모의면접", source: source, status: .failed, failure: PickyMeetingCoordinator.plainText(error),
                virtual: source == .virtual ? PickyMeetingVirtual(personaName: "면접관", mode: .handsFree) : nil,
                createdAt: Date(timeIntervalSince1970: 0))
            return source == .virtual ? Presentation.banner(failed) : PickyHubMeetingsPresentation.banner(failed)
        }
        #expect(banner(PickyMeetingCaptureError.microphoneDenied) == L10n.t("hub.meetings.virtual.failure.microphone"))
        #expect(banner(PickyConversationError.speechRecognitionDenied) == L10n.t("hub.meetings.virtual.failure.speechRecognition"))
        #expect(banner(PickyConversationError.handsFreeNeedsNewerMacOS) == L10n.t("hub.meetings.virtual.failure.handsFree"))
        #expect(banner(PickyConversationError.languageUnsupported) == L10n.t("hub.meetings.virtual.failure.language"))
        #expect(banner(PickyMeetingCaptureError.notRecording) == L10n.t("hub.meetings.virtual.banner.failed"))
        // A recorded meeting keeps its own sentences.
        #expect(banner(PickyMeetingCaptureError.microphoneDenied, source: .recorded) == L10n.t("hub.meetings.failure.microphone"))
    }
}
