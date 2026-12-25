//
//  PickyShortcutPauseSettingsRow.swift
//  Picky
//
//  The "Pause Shortcuts" switch in the Shortcuts card (PickyShortcutPause.swift). It shows and changes the pause
//  itself, not a stored setting, so it has no draft and no Save.
//

import SwiftUI

struct PickyShortcutPauseSettingsRow: View {
    @ObservedObject var pause: PickyShortcutPauseController

    var body: some View {
        PickyHubSettingsRow(
            title: "settings.shortcutPause.title",
            detail: pause.isPaused ? "settings.shortcutPause.detail.paused" : "settings.shortcutPause.detail"
        ) {
            Toggle(L10n.t("settings.shortcutPause.title"), isOn: Binding(
                get: { pause.isPaused },
                set: { $0 ? pause.pause() : pause.resume() }
            ))
            .labelsHidden()
            .toggleStyle(.pickySwitch(.hub))
        }
    }
}
