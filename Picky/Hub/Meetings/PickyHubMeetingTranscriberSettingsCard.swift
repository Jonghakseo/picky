//
//  PickyHubMeetingTranscriberSettingsCard.swift
//  Picky
//
//  The "회의 받아쓰기" card, next to the dictation provider settings: which transcriber writes a meeting's final text. The Host
//  keeps the choice (`getMeetingSettings`, `setMeetingSettings`), so the card and `picky meeting-settings` change the same
//  value. The live view while recording is always Apple; Groq uses the dictation's Groq key.
//

import SwiftUI

struct PickyHubMeetingTranscriberSettingsCard: View {
    @ObservedObject var store: PickyMeetingStore

    /// The transcribers to pick from. One the Host holds that is not among them (set from the command line) is listed too,
    /// so the picker never shows a choice the Host does not have.
    static func options(current: String) -> [PickyNativeMenuOption<String>] {
        var ids = PickyHubMeetingsPresentation.transcriberChoices
        if !ids.contains(current) { ids.append(current) }
        return ids.map { PickyNativeMenuOption(value: $0, title: PickyHubMeetingsPresentation.transcriberName($0)) }
    }

    var body: some View {
        let current = store.settings?.transcriber ?? PickyMeetingTranscriber.apple
        PickyHubSettingsCard("settings.meetings.card") {
            PickyHubSettingsRow(
                title: "settings.meetings.transcriber",
                detail: "settings.meetings.transcriber.detail",
                controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth + PickyHubTheme.Spacing.field * 4,
                showsDivider: store.settingsChangeFailed
            ) {
                PickyHubMenuPicker(
                    title: L10n.t("settings.meetings.transcriber"),
                    selection: Binding(get: { current }, set: { store.setTranscriber($0) }),
                    options: Self.options(current: current)
                )
                .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.modelMenuWidth + 40)
                .disabled(store.settings == nil)
                .opacity(store.settings == nil ? PickyHubTheme.Control.disabledOpacity : 1)
            }
            if store.settingsChangeFailed {
                PickyHubSettingsRowContent(showsDivider: false) {
                    PickyHubInlineStatus(tone: .error, message: L10n.t("settings.meetings.transcriber.failed"))
                }
            }
        }
    }
}
