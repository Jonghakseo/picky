//
//  PickyDeviceControlPresence.swift
//  Picky
//
//  Whether the user is using this Mac right now, for device control (docs/device-control-design.md 8.5.6). While they
//  are, Picky acts only from behind their window and hands a step it cannot do there back to them. While they are away,
//  such a step is done in front. The readings come from `PickyMacPresenceSource`, which the phone push rule reads too.
//

import Foundation

extension PickyMacDisplayHolder {
    var isKeepAwakeTool: Bool { PickyDeviceControlKeepAwakeTools.contains(processName: processName, bundleID: bundleID) }
}

/// Tools whose job is keeping the Mac and its display awake whether or not anyone watches, which the user can have Picky
/// ignore (`PickyDeviceControlUserSettings.ignoresKeepAwakeTools`). The one list of them. Apps are known by bundle
/// identifier; `caffeinate` has none and is known by process name. KeepingYouAwake holds no assertion itself: it runs
/// `caffeinate`, which the process name catches. Apps whose display assertion means someone watches (a
/// browser playing video, a call, Keynote) stay out, so they keep counting as the user being there.
enum PickyDeviceControlKeepAwakeTools {
    static let bundleIDs: Set<String> = [
        "com.if.Amphetamine",
        "info.marcel-dierkes.KeepingYouAwake",
        "com.sindresorhus.Lungo",
        "com.lightheadsw.caffeine",
        "com.intelliscapesolutions.caffeine",
        "de.martinlexow.Theine",
    ]
    /// Command-line tools, by the process name macOS lists with their assertions (`pmset -g assertions`).
    static let processNames: Set<String> = ["caffeinate"]

    static func contains(processName: String, bundleID: String?) -> Bool {
        if let bundleID { return bundleIDs.contains(bundleID) }
        return processNames.contains(processName)
    }
}

/// When the user counts as using the Mac. Pure, so the rule is testable without a Mac's state. No hardware input for the
/// user's away delay (`PickyDeviceControlAwayDelay`, five minutes by default) on an unlocked screen, with nothing keeping
/// the display awake, means the user is away. The default is longer than the phone push rule's two minutes
/// (`MAC_IN_USE_IDLE_SECONDS`): a push skipped by mistake is a lost notice, while a step done in front by mistake moves the
/// user's window (design 8.5.6).
enum PickyDeviceControlPresencePolicy {
    enum Decision: Equatable, Sendable {
        case inUse(Reason)
        /// The user is away, but the screen is locked or hidden: nothing may be done in front of it.
        case screenHidden
        case away
    }

    enum Reason: Equatable, Sendable {
        /// Hardware input within the away delay.
        case recentInput
        /// The user clicked, typed, or scrolled since this run started.
        case inputDuringRun
        /// Another app keeps the display awake, as a video, a call, or a presentation does without any input. A
        /// keep-awake tool counts too, unless the user chose to ignore those.
        case displayKeptAwake([PickyMacDisplayHolder])
    }

    /// A hidden screen comes first: nobody uses a locked Mac, and whatever else holds, nothing is done in front of it.
    static func decide(
        userIdleSeconds: TimeInterval, screenHidden: Bool, displayAwakeHolders: [PickyMacDisplayHolder], inputDuringRun: Bool,
        settings: PickyDeviceControlUserSettings
    ) -> Decision {
        if screenHidden { return .screenHidden }
        if inputDuringRun { return .inUse(.inputDuringRun) }
        if userIdleSeconds < settings.awayDelay.seconds { return .inUse(.recentInput) }
        let holders = settings.ignoresKeepAwakeTools ? displayAwakeHolders.filter { !$0.isKeepAwakeTool } : displayAwakeHolders
        if !holders.isEmpty { return .inUse(.displayKeptAwake(holders)) }
        return .away
    }
}
