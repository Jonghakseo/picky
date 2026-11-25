// 중급 (intermediate) guides.
//
// Layers and clips for each guide live beside this file:
//   IntermediateArm.swift, IntermediateAttach.swift, IntermediateResults.swift,
//   IntermediateQuickStart.swift, IntermediatePlugins.swift,
//   IntermediateAppControl.swift (+ IntermediateAppControlLayers.swift),
//   IntermediateRewind.swift, IntermediateToolHistory.swift, IntermediateVault.swift
// `IntermediateSupport.swift` holds the shared stores and card/Dock helpers.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum IntermediateGuides {
    static var all: [GuideDefinition] { [
        GuideDefinition(
            id: "arm-pickle",
            steps: [
                .init(clip: armOnce),
                .init(clip: armPin),
                .init(clip: armDockMenu),
            ]
        ),
        GuideDefinition(
            id: "attach-mention",
            steps: [
                .init(clip: attachDrop),
                .init(clip: attachMention),
                .init(clip: attachSlash),
            ]
        ),
        GuideDefinition(id: "results", steps: [.native]),
        GuideDefinition(
            id: "quick-start",
            steps: [
                .init(clip: qsHub),
                .init(clip: qsPickle),
            ]
        ),
        GuideDefinition(
            id: "plugins",
            steps: [
                .init(clip: pluginOpen),
                .init(clip: pluginInstall),
                .init(clip: pluginDone),
            ]
        ),
        appControlGuide,
        connectServicesGuide,
        hubCalendarGuide,
        meetingRecordGuide,
        meetingHandoffGuide,
        rewindGuide,
        toolHistoryGuide,
        vaultGuide,
    ] }

    static func renderLayers(hub: StageHubFixture) throws {
        try renderArmLayers()
        try renderAttachLayers()
        try renderResultsLayers()
        try renderQuickStartLayers(hub: hub)
        try renderPluginLayers(hub: hub)
        try renderAppControlLayers(hub: hub)
        try renderCalendarLayers(hub: hub)
        try renderMeetingLayers(hub: hub)
        try renderRewindLayers()
        try renderToolHistoryLayers()
        try renderVaultHUDLayers()
    }

    // MARK: arm-pickle clips

    /// One-shot: click the header badge, then ask by voice; the request lands in that Pickle.
    static let armOnce = GuideClip(duration: 7.4) { t in
        var s = DesktopState()
        s.mascot = nil
        let toBadge = easeInOut(prog(t, 0.2, 0.8))
        let toScreen = easeInOut(prog(t, 1.7, 0.6))
        let start = CGPoint(x: 1180, y: 560)
        s.cursor = toScreen > 0 ? lerp(badgeCenter, armCursor, toScreen) : lerp(start, badgeCenter, toBadge)
        if t >= 1.0 && t < 1.45 { s.clickRipple = (badgeCenter, prog(t, 1.0, 0.45)) }

        let landed = t >= 5.4
        let armed = t >= 1.1 && !landed
        s.card = landed ? "ia-card-landed" : (armed ? "ia-card-armed" : "ia-card-idle")
        if t >= 1.1 && t < 1.3 { s.card = "ia-card-armed"; s.cardPrevious = "ia-card-idle"; s.cardMix = easeOut(prog(t, 1.1, 0.2)) }
        if t >= 5.4 && t < 5.7 { s.cardPrevious = "ia-card-armed"; s.cardMix = easeOut(prog(t, 5.4, 0.3)) }
        s.dock = landed ? "ia-dock-landed" : (armed ? "ia-dock-armed" : "ia-dock-idle")
        s.dockPrevious = nil
        if t >= 1.1 && t < 1.3 { s.dockPrevious = "ia-dock-idle"; s.dockMix = easeOut(prog(t, 1.1, 0.2)) }
        if t >= 5.4 && t < 5.7 { s.dockPrevious = "ia-dock-armed"; s.dockMix = easeOut(prog(t, 5.4, 0.3)) }

        // Push-to-Talk
        if t >= 2.5 {
            s.mascotTime = t
            s.mascot = t < 4.6 ? .listening : (t < 5.4 ? .processing : nil)
            s.captureBorder = window(t, 2.5, 5.2, fade: 0.25)
            if t < 5.0 {
                s.voice = prefixLayer("ia-voice", armVoice, words: false, prog(t, 2.7, 1.4))
                s.voiceOpacity = 1 - prog(t, 4.8, 0.2)
            }
        }
        if t >= 4.7 && t < 5.5 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 4.7, 5.5, fade: 0.15) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.2, focus: CGPoint(x: 1000, y: 410)),
                          keys: pushToTalkKeys(t, show: 2.3, press: 2.5, release: 4.6, hide: 5.1))
    }

    /// Pin: press and hold the badge for about a second.
    static let armPin = GuideClip(duration: 5.0) { t in
        var s = DesktopState()
        s.mascot = nil
        let toBadge = easeInOut(prog(t, 0.2, 0.8))
        s.cursor = lerp(CGPoint(x: 1180, y: 560), badgeCenter, toBadge)
        let hold = prog(t, 1.2, 1.0)
        let pinned = t >= 2.2
        s.card = pinned ? "ia-card-pinned" : "ia-card-idle"
        s.dock = pinned ? "ia-dock-pinned" : "ia-dock-idle"
        if t >= 2.2 && t < 2.4 {
            s.cardPrevious = "ia-card-idle"; s.cardMix = easeOut(prog(t, 2.2, 0.2))
            s.dockPrevious = "ia-dock-idle"; s.dockMix = easeOut(prog(t, 2.2, 0.2))
        }
        if t >= 1.2 && t < 2.3 {
            let step = Int((hold * 15).rounded())
            s.top = [StageOverlay(name: "ia-ring-\(step)", origin: CGPoint(x: badgeCenter.x - 24, y: badgeCenter.y - 24))]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.2, focus: CGPoint(x: 1000, y: 410)))
    }

    /// Dock right-click menu: Pin Picky Input to This Pickle.
    static let armDockMenu = GuideClip(duration: 6.0) { t in
        var s = DesktopState()
        s.mascot = nil
        let menuOrigin = CGPoint(x: armDockRow.x - IntermediateDockMenu.size.width, y: armDockRow.y + 4)
        let pinItem = CGPoint(x: menuOrigin.x + 60, y: menuOrigin.y + 5 + 11)
        let toRow = easeInOut(prog(t, 0.2, 0.8))
        let toItem = easeInOut(prog(t, 1.9, 0.6))
        let start = CGPoint(x: 1180, y: 560)
        s.cursor = toItem > 0 ? lerp(armDockRow, pinItem, toItem) : lerp(start, armDockRow, toRow)
        if t >= 1.1 && t < 1.55 { s.clickRipple = (armDockRow, prog(t, 1.1, 0.45)) }
        if t >= 2.8 && t < 3.25 { s.clickRipple = (pinItem, prog(t, 2.8, 0.45)) }
        let pinned = t >= 3.0
        s.card = pinned ? "ia-card-pinned" : "ia-card-idle"
        s.dock = pinned ? "ia-dock-pinned" : "ia-dock-idle"
        if t >= 3.0 && t < 3.25 {
            s.cardPrevious = "ia-card-idle"; s.cardMix = easeOut(prog(t, 3.0, 0.25))
            s.dockPrevious = "ia-dock-idle"; s.dockMix = easeOut(prog(t, 3.0, 0.25))
        }
        if t >= 1.2 && t < 3.0 {
            s.aboveHUD = [StageOverlay(name: t >= 2.3 ? "ia-menu-pin" : "ia-menu", origin: menuOrigin, opacity: easeOut(prog(t, 1.2, 0.12)))]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.2, focus: CGPoint(x: 1000, y: 410)))
    }
}
