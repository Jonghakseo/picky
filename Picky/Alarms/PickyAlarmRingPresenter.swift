//
//  PickyAlarmRingPresenter.swift
//  Picky
//
//  What happens at the moment an alarm rings, besides the card next to the
//  dock that stays until the user acts on it: a chime every time, and the
//  message said once at the cursor when Picky is idle. An alarm never cuts
//  into a reply the user is listening to or a voice input in progress; then
//  the chime and the card carry it alone.
//

import AppKit

@MainActor
enum PickyAlarmRingPresenter {
    static let chimeSoundName = NSSound.Name("Glass")

    static func present(
        _ alarm: PickyAlarm,
        isReminder: Bool,
        isIdle: Bool,
        say: (String) -> Void,
        playChime: () -> Void = { NSSound(named: chimeSoundName)?.play() }
    ) {
        playChime()
        guard !isReminder, isIdle else { return }
        say(alarm.message)
    }
}
