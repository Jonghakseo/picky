//
//  PickyHubVirtualMeetingPresentation.swift
//  Picky
//
//  What the Hub's meetings page says about a virtual meeting (a spoken 1:1 with a persona, docs/virtual-meeting-plan.md), as plain
//  values, and the drafts of the start sheet and the persona editor with the rules for when they can be sent. Wording follows the
//  approved mockup (.agents/skills/picky-swift-ui-mockup/references/virtual-meeting/, scenes 01, 10 to 12, 40 to 44, 50 to 52).
//

import Combine
import Foundation

enum PickyHubVirtualMeetingPresentation {
    // MARK: - Words

    static func modeName(_ mode: PickyMeetingTalkMode) -> String {
        switch mode {
        case .pushToTalk: L10n.t("hub.meetings.virtual.mode.pushToTalk")
        case .handsFree: L10n.t("hub.meetings.virtual.mode.handsFree")
        }
    }

    /// The line under a persona's chip, and the hint of the info tab's 상대 row: what the persona is like. Picky as itself has a line of
    /// its own; an empty description says nothing.
    static func personaLine(description: String?) -> String? {
        guard let description = description?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        return description.isEmpty ? nil : description
    }

    static var noPersonaLine: String { L10n.t("hub.meetings.virtual.persona.picky.line") }

    /// The name of a persona written for one talk and not kept.
    static var oneTimePersonaName: String { L10n.t("hub.meetings.virtual.persona.oneTimeName") }

    // MARK: - List and header

    /// The list row's second line: the other side first, then where the conversation stands, or its length and actions once written.
    static func rowMeta(_ meeting: PickyMeetingSummary) -> String {
        let persona = meeting.virtualPersonaName ?? PickyMeetingPersonaLimits.noPersonaName
        var parts = [persona]
        switch meeting.status {
        case .recording: parts.append(L10n.t("hub.meetings.virtual.status.talking"))
        case .paused: parts.append(L10n.t("hub.meetings.virtual.status.paused"))
        // The Host stays `transcribing` for a moment after the end while it waits for the recording's files; nothing is transcribed.
        case .transcribing, .summarizing: parts.append(L10n.t("hub.meetings.status.summarizing"))
        case .ready:
            if let duration = meeting.durationMs { parts.append(PickyHubMeetingsPresentation.durationText(milliseconds: duration)) }
            parts.append(PickyHubMeetingsPresentation.actionProgressText(meeting.actionCounts))
        default:
            if let status = PickyHubMeetingsPresentation.statusLabel(meeting) { parts.append(status) }
            if meeting.status == .failed, let duration = meeting.durationMs {
                parts.append(PickyHubMeetingsPresentation.durationText(milliseconds: duration))
            }
        }
        return parts.joined(separator: " · ")
    }

    /// The line under the detail's title: when it was, with whom, and how ("11월 22일 오후 12:31–12:49 · 악마의 대변인 · 핸즈프리").
    static func headerMeta(_ meeting: PickyMeetingSummary, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        var parts = [PickyHubMeetingsPresentation.whenText(meeting, calendar: calendar, locale: locale)]
        if let persona = meeting.virtualPersonaName { parts.append(persona) }
        if let mode = meeting.virtual?.mode { parts.append(modeName(mode)) }
        return parts.joined(separator: " · ")
    }

    /// "이어서 대화": a finished conversation (or one whose notes failed) can be opened again.
    static func canContinue(_ meeting: PickyMeetingSummary) -> Bool {
        meeting.isVirtual && (meeting.status == .ready || meeting.status == .failed)
    }

    /// The detail's banner while the conversation runs; the other states read as any meeting's.
    static func banner(_ meeting: PickyMeetingSummary, now: Date = Date(), liveElapsed: TimeInterval? = nil) -> String? {
        switch meeting.status {
        case .recording:
            let elapsed = liveElapsed ?? now.timeIntervalSince(meeting.startedAt ?? meeting.createdAt)
            return L10n.t("hub.meetings.virtual.banner.talking", PickyMeetingTimeFormat.elapsed(elapsed) as NSString)
        case .paused:
            return meeting.virtual?.isPausedBySilence == true
                ? L10n.t("hub.meetings.virtual.banner.pausedBySilence") : L10n.t("hub.meetings.virtual.banner.paused")
        case .transcribing:
            return L10n.t("hub.meetings.banner.summarizing")
        default:
            return PickyHubMeetingsPresentation.banner(meeting, now: now, liveElapsed: liveElapsed)
        }
    }

    // MARK: - Info tab

    /// Who wrote the transcript's words. Hands-free hears the user with Apple's on-device speech; push to talk with the voice input's
    /// own engine. The persona's words are the model's text either way, which the hint says.
    static func transcriberValue(_ mode: PickyMeetingTalkMode?) -> String {
        mode == .handsFree ? L10n.t("hub.meetings.virtual.info.transcriber.apple") : L10n.t("hub.meetings.virtual.info.transcriber.voiceInput")
    }

    /// "두 목소리 · 9.4MB", or no recording.
    static func recordingValue(bytes: Int) -> String {
        guard bytes > 0 else { return L10n.t("hub.meetings.info.size.none") }
        return L10n.t("hub.meetings.virtual.info.recording.value", PickyHubMeetingsPresentation.sizeText(bytes))
    }

    // MARK: - Start sheet

    /// Whether this Mac can hear the end of speech by itself (SpeechAnalyzer's SpeechDetector, macOS 26).
    static var handsFreeAvailable: Bool {
        ProcessInfo.processInfo.isOperatingSystemAtLeast(OperatingSystemVersion(majorVersion: 26, minorVersion: 0, patchVersion: 0))
    }

    /// The hint under the way of talking: what the chosen way does, or why hands-free is not offered.
    static func modeHint(_ mode: PickyMeetingTalkMode, handsFreeAvailable: Bool) -> String {
        guard handsFreeAvailable else { return L10n.t("hub.meetings.virtual.sheet.mode.unavailable") }
        switch mode {
        case .pushToTalk: return L10n.t("hub.meetings.virtual.sheet.mode.pushToTalk.hint")
        case .handsFree: return L10n.t("hub.meetings.virtual.sheet.mode.handsFree.hint")
        }
    }

    /// A chip of the start sheet: Picky as itself (always first, never deleted), a saved persona, or one written for this talk.
    enum PersonaChoice: Hashable {
        case picky
        case saved(String)
        case custom
    }

    /// The choice the sheet opens on: the persona used last while it still exists, else Picky.
    static func initialChoice(lastPersonaID: String?, personas: [PickyMeetingPersona]) -> PersonaChoice {
        guard let lastPersonaID, personas.contains(where: { $0.id == lastPersonaID }) else { return .picky }
        return .saved(lastPersonaID)
    }

    /// The way of talking the sheet opens on: the one used last, unless this Mac cannot do hands-free.
    static func initialMode(last: PickyMeetingTalkMode, handsFreeAvailable: Bool) -> PickyMeetingTalkMode {
        handsFreeAvailable ? last : .pushToTalk
    }

    /// The line under the chips for the choice: what the persona is like.
    static func choiceLine(_ choice: PersonaChoice, personas: [PickyMeetingPersona]) -> String? {
        switch choice {
        case .picky: noPersonaLine
        case .saved(let id): personaLine(description: personas.first { $0.id == id }?.description)
        case .custom: nil
        }
    }

    /// What `startVirtualMeeting` carries for a draft.
    struct StartArguments: Equatable {
        let title: String
        let personaID: String?
        let persona: PickyMeetingPersonaInput?
        let savePersona: Bool
        let context: String?
        let mode: PickyMeetingTalkMode
    }

    static let titleMaxLength = 300
    static let contextMaxLength = 4000

    /// The command for what the sheet holds, or nil while something it needs is missing: the agenda, a written persona's description,
    /// and a name when that persona is to be kept. A saved persona that left the list meanwhile talks as Picky.
    static func startArguments(
        agenda: String, choice: PersonaChoice, customDescription: String, savesCustom: Bool, customName: String, context: String,
        mode: PickyMeetingTalkMode, personas: [PickyMeetingPersona], handsFreeAvailable: Bool
    ) -> StartArguments? {
        let title = oneLine(agenda)
        guard !title.isEmpty, hostLength(title) <= titleMaxLength else { return nil }
        let trimmedContext = context.trimmingCharacters(in: .whitespacesAndNewlines)
        guard hostLength(trimmedContext) <= contextMaxLength else { return nil }
        let mode = handsFreeAvailable ? mode : .pushToTalk
        var personaID: String?
        var persona: PickyMeetingPersonaInput?
        var save = false
        switch choice {
        case .picky:
            break
        case .saved(let id):
            if personas.contains(where: { $0.id == id }) { personaID = id }
        case .custom:
            let description = customDescription.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !description.isEmpty, hostLength(description) <= PickyMeetingPersonaLimits.descriptionMaxLength else { return nil }
            // A persona written for this talk only is called "상대" in the transcript; without a name the Host would call it Picky.
            var name = oneTimePersonaName
            // A full list takes no new persona: the box is off then, and the talk goes on with this one unsaved.
            if savesCustom, !personaLimitReached(personas) {
                let trimmedName = oneLine(customName)
                guard !trimmedName.isEmpty, hostLength(trimmedName) <= PickyMeetingPersonaLimits.nameMaxLength else { return nil }
                name = trimmedName
                save = true
            }
            persona = PickyMeetingPersonaInput(name: name, description: description)
        }
        return StartArguments(
            title: title, personaID: personaID, persona: persona, savePersona: save, context: trimmedContext.isEmpty ? nil : trimmedContext, mode: mode)
    }

    /// What the sheet remembers once a conversation started: the saved persona (none for Picky or a one-time persona) and the way.
    static func rememberedChoice(_ arguments: StartArguments) -> PickyVirtualMeetingSettings {
        PickyVirtualMeetingSettings(personaID: arguments.personaID, mode: arguments.mode)
    }

    /// A box of the start sheet or the persona editor whose words the Host takes only up to a length.
    enum LimitedField {
        case agenda, context, personaName, personaDescription, personaFeedback

        var maxLength: Int {
            switch self {
            case .agenda: titleMaxLength
            case .context: contextMaxLength
            case .personaName: PickyMeetingPersonaLimits.nameMaxLength
            case .personaDescription: PickyMeetingPersonaLimits.descriptionMaxLength
            case .personaFeedback: PickyMeetingPersonaLimits.feedbackMaxLength
            }
        }

        /// Counted as the command sends it, and as the Host counts (`hostLength`): an agenda or a name on one line, the rest without
        /// the space around it.
        func length(of text: String) -> Int {
            switch self {
            case .agenda, .personaName: PickyHubVirtualMeetingPresentation.hostLength(PickyHubVirtualMeetingPresentation.oneLine(text))
            case .context, .personaDescription, .personaFeedback:
                PickyHubVirtualMeetingPresentation.hostLength(text.trimmingCharacters(in: .whitespacesAndNewlines))
            }
        }
    }

    /// The line under a box that holds too much, which is why its dialog's button is off: "300자까지 쓸 수 있어요. 지금 312자예요."
    static func tooLong(_ text: String, _ field: LimitedField) -> String? {
        let length = field.length(of: text)
        guard length > field.maxLength else { return nil }
        return L10n.t("hub.meetings.virtual.sheet.tooLong", Int64(field.maxLength), Int64(length))
    }

    // MARK: - Notes

    /// The notes tab of a finished conversation without notes: the user said nothing, so there was nothing to write up.
    static func emptyNotesKey(_ meeting: PickyMeetingSummary) -> PickyL10nKey {
        meeting.isVirtual ? "hub.meetings.virtual.notes.empty" : "hub.meetings.notes.empty"
    }

    /// A length as the Host's limits count it: zod's `.max` on a string counts UTF-16 code units, so an emoji is two or more.
    static func hostLength(_ text: String) -> Int {
        text.utf16.count
    }

    fileprivate static func oneLine(_ text: String) -> String {
        text.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: - Persona editor

    /// How many personas the Host keeps (`meeting-personas.ts`): a new one past it is refused, changing one in the list is not.
    static let personaMaxCount = 50

    static func personaLimitReached(_ personas: [PickyMeetingPersona]) -> Bool {
        personas.count >= personaMaxCount
    }

    /// Why "새 상대" and saving a "직접 만들기" persona are off, or nil while the list has room.
    static func personaLimitLine(_ personas: [PickyMeetingPersona]) -> String? {
        personaLimitReached(personas) ? L10n.t("hub.meetings.virtual.personas.limit", Int64(personaMaxCount)) : nil
    }

    /// The persona the editor sends, or nil while its name or description is missing or too long.
    static func personaInput(name: String, description: String, opens: PickyMeetingPersonaOpens, feedback: String) -> PickyMeetingPersonaInput? {
        let name = oneLine(name)
        let description = description.trimmingCharacters(in: .whitespacesAndNewlines)
        let feedback = feedback.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, hostLength(name) <= PickyMeetingPersonaLimits.nameMaxLength,
              !description.isEmpty, hostLength(description) <= PickyMeetingPersonaLimits.descriptionMaxLength,
              hostLength(feedback) <= PickyMeetingPersonaLimits.feedbackMaxLength else { return nil }
        return PickyMeetingPersonaInput(name: name, description: description, opens: opens, feedback: feedback)
    }
}

/// What the start sheet holds while it is open. A reference, so the sheet keeps it while 상대 관리 is shown in its place and comes back.
@MainActor
final class PickyHubVirtualMeetingStartDraft: ObservableObject {
    nonisolated deinit {}

    @Published var agenda = ""
    @Published var choice: PickyHubVirtualMeetingPresentation.PersonaChoice
    @Published var customDescription = ""
    @Published var savesCustom = false
    @Published var customName = ""
    @Published var context = ""
    @Published var mode: PickyMeetingTalkMode
    @Published var isStarting = false
    /// Why the last start was refused, shown in the sheet until the next try.
    @Published var failure: String?
    /// Why the last persona command of 상대 관리 failed, shown there until the next one.
    @Published var personaFailure: String?
    /// The start sheet and 상대 관리 as last shown for this draft, to tell whether a late answer has a dialog to land in.
    var sheetPresentationID: UUID?
    var managerPresentationID: UUID?

    init(choice: PickyHubVirtualMeetingPresentation.PersonaChoice = .picky, mode: PickyMeetingTalkMode = .pushToTalk) {
        self.choice = choice
        self.mode = mode
    }

    /// A draft opened on the choices the user started with last.
    convenience init(remembered: PickyVirtualMeetingSettings, personas: [PickyMeetingPersona], handsFreeAvailable: Bool) {
        self.init(
            choice: PickyHubVirtualMeetingPresentation.initialChoice(lastPersonaID: remembered.personaID, personas: personas),
            mode: PickyHubVirtualMeetingPresentation.initialMode(last: remembered.mode, handsFreeAvailable: handsFreeAvailable)
        )
    }

    func arguments(personas: [PickyMeetingPersona], handsFreeAvailable: Bool) -> PickyHubVirtualMeetingPresentation.StartArguments? {
        PickyHubVirtualMeetingPresentation.startArguments(
            agenda: agenda, choice: choice, customDescription: customDescription, savesCustom: savesCustom, customName: customName,
            context: context, mode: mode, personas: personas, handsFreeAvailable: handsFreeAvailable)
    }

    /// A persona chosen here was deleted in 상대 관리: the sheet goes back to Picky.
    func reconcile(with personas: [PickyMeetingPersona]) {
        if case .saved(let id) = choice, !personas.contains(where: { $0.id == id }) { choice = .picky }
    }
}
