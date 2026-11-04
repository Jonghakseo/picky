//
//  PickyHubMeetingAutomationSettingsCard.swift
//  Picky
//
//  The "회의 도우미" card, under the meeting transcriber card: reading meetings from the calendar, the briefing before them and
//  how early it comes, asking about calls, and looking for promises while a meeting records. The Host keeps the values
//  (`setMeetingSettings`), so the card and `picky meeting-settings` change the same ones. Asking about calls is the app's own
//  behavior (the Host only keeps the switch); the rest the Host acts on.
//

import SwiftUI

enum PickyHubMeetingAutomationPresentation {
    /// How early the briefing can come. A value the Host holds that is not among them (set from the command line) is listed too,
    /// so the picker never shows a choice the Host does not have.
    static let briefingLeadChoices = [5, 10, 15, 30, 60]

    static func leadOptions(current: Int) -> [Int] {
        briefingLeadChoices.contains(current) ? briefingLeadChoices : (briefingLeadChoices + [current]).sorted()
    }
}

struct PickyHubMeetingAutomationSettingsCard: View {
    @ObservedObject var store: PickyMeetingStore

    var body: some View {
        let settings = store.settings
        let isLoaded = settings != nil
        let current = settings ?? PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple)
        PickyHubSettingsCard("settings.meetings.automation.card") {
            switchRow("settings.meetings.calendarSync", detail: "settings.meetings.calendarSync.detail", isOn: current.calendarSync) {
                store.changeSettings(PickyMeetingSettingsChange(calendarSync: $0))
            }
            switchRow("settings.meetings.briefings", detail: "settings.meetings.briefings.detail", isOn: current.briefings) {
                store.changeSettings(PickyMeetingSettingsChange(briefings: $0))
            }
            if current.briefings {
                PickyHubSettingsRow(
                    title: "settings.meetings.briefingLead",
                    detail: "settings.meetings.briefingLead.detail",
                    controlMaxWidth: PickyHubSettingsLayout.pairedControlWidth
                ) {
                    PickyHubMenuPicker(
                        title: L10n.t("settings.meetings.briefingLead"),
                        selection: Binding(
                            get: { current.briefingLeadMinutes },
                            set: { store.changeSettings(PickyMeetingSettingsChange(briefingLeadMinutes: $0)) }
                        ),
                        options: PickyHubMeetingAutomationPresentation.leadOptions(current: current.briefingLeadMinutes).map {
                            PickyNativeMenuOption(value: $0, title: L10n.t("settings.meetings.briefingLead.option", Int64($0)))
                        }
                    )
                    .pickyHubSettingsMenuWidth(PickyHubSettingsLayout.pairedControlWidth)
                }
                .disabled(!isLoaded)
            }
            switchRow("settings.meetings.detectCalls", detail: "settings.meetings.detectCalls.detail", isOn: current.detectCalls) {
                store.changeSettings(PickyMeetingSettingsChange(detectCalls: $0))
            }
            switchRow(
                "settings.meetings.liveCandidates", detail: "settings.meetings.liveCandidates.detail",
                isOn: current.liveCandidates, showsDivider: store.settingsChangeFailed
            ) {
                store.changeSettings(PickyMeetingSettingsChange(liveCandidates: $0))
            }
            if store.settingsChangeFailed {
                PickyHubSettingsRowContent(showsDivider: false) {
                    PickyHubInlineStatus(tone: .error, message: L10n.t("settings.meetings.transcriber.failed"))
                }
            }
        }
        .disabled(!isLoaded)
        .opacity(isLoaded ? 1 : PickyHubTheme.Control.disabledOpacity)
    }

    private func switchRow(
        _ title: PickyL10nKey, detail: PickyL10nKey, isOn: Bool, showsDivider: Bool = true, set: @escaping (Bool) -> Void
    ) -> some View {
        PickyHubSettingsRow(title: title, detail: detail, showsDivider: showsDivider) {
            Toggle(title.resolved, isOn: Binding(get: { isOn }, set: set))
                .labelsHidden()
                .toggleStyle(.switch)
                .tint(PickyHubTheme.Colors.action)
        }
    }
}
