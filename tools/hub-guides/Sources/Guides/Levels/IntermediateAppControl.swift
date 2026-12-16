// app-control: Picky operates another app while the user keeps working (docs/user-manual.md 16).
// One sign-up form run of six steps (name, email, company, attendance, the confirm question, Submit)
// carries steps 1 to 5; step 6 is a Chrome page and step 7 the Hub setting. Layers are in
// IntermediateAppControlLayers.swift.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    static var appControlGuide: GuideDefinition {
        GuideDefinition(
            id: "app-control",
            steps: [
                .init(clip: acAsk),
                .init(clip: acProgress),
                .init(clip: acBorder),
                .init(clip: acConfirm),
                .init(clip: acTakeOver),
                .init(clip: acChrome),
                .init(clip: acSettings),
            ]
        )
    }

    // MARK: Motion helpers

    /// One input step: the ring appears, the mascot flies beside it and presses, the action lands,
    /// a ripple spreads, and the ring fades (`PickyDeviceControlPresenter`).
    struct AcAction {
        let element: CGRect
        let ring: String
        let ringAt: Double
        let flyAt: Double
        var flyFor: Double = 0.55
        var land: Double { flyAt + flyFor }
        /// The press holds for `PickyDeviceControlPacing.pressHold` (150 ms) before the executor dispatches. That is the
        /// Deliberate action speed's order; at Balanced (the default) and Fast the input does not wait for the press.
        var dispatch: Double { land + 0.15 }
    }

    struct AcRun {
        var mascot: CGPoint
        var mascotScale: Double
        var done: Int
        var overlays: [StageOverlay]
    }

    /// Where the mascot is, how many actions have landed, and the rings and ripples at `t`.
    static func acRun(_ t: Double, _ actions: [AcAction], from start: CGPoint) -> AcRun {
        var position = start
        var scale = 1.0
        var done = 0
        var overlays: [StageOverlay] = []
        var previous = start
        for action in actions {
            let anchor = AC.anchor(action.element)
            if t >= action.flyAt {
                let x = easeInOut(prog(t, action.flyAt, action.flyFor))
                let lift = min(110, hypot(anchor.x - previous.x, anchor.y - previous.y) * 0.35)
                let control = CGPoint(x: (previous.x + anchor.x) / 2, y: min(previous.y, anchor.y) - lift)
                position = CGPoint(x: (1 - x) * (1 - x) * previous.x + 2 * (1 - x) * x * control.x + x * x * anchor.x,
                                   y: (1 - x) * (1 - x) * previous.y + 2 * (1 - x) * x * control.y + x * x * anchor.y)
                scale = 1 + 0.22 * sin(.pi * x)
                if t >= action.land { scale = acPress(t, at: action.land) }
            }
            if t >= action.dispatch { done += 1 }
            let fadeStart = action.dispatch + 0.05
            if t >= action.ringAt && t < fadeStart + 0.45 {
                let frame = AC.ringLayerFrame(action.element)
                overlays.append(StageOverlay(name: "ac-ring-\(action.ring)", origin: frame.origin,
                                             opacity: min(prog(t, action.ringAt, 0.12), 1 - prog(t, fadeStart, 0.45))))
                if t >= fadeStart {
                    let step = min(AC.rippleFrames, Int(prog(t, fadeStart, 0.45) * Double(AC.rippleFrames)) + 1)
                    overlays.append(StageOverlay(name: "ac-ripple-\(action.ring)-\(step)", origin: frame.origin))
                }
            }
            previous = anchor
        }
        return AcRun(mascot: position, mascotScale: scale, done: done, overlays: overlays)
    }

    /// Press: down to 0.86 in 120 ms, then a spring back (`PickyDeviceControlMascotMotion`).
    static func acPress(_ t: Double, at land: Double) -> Double {
        if t < land + 0.12 { return lerp(1, 0.86, easeOut(prog(t, land, 0.12))) }
        return lerp(0.86, 1, backOut(prog(t, land + 0.12, 0.25)))
    }

    /// A mascot flight that is not an approach: back beside the pointer once the run ends.
    static func acFlyBack(_ t: Double, from: CGPoint, to: CGPoint, start: Double, duration: Double = 0.55) -> (CGPoint, Double) {
        let x = easeInOut(prog(t, start, duration))
        return (lerp(from, to, x), 1 + 0.18 * sin(.pi * x))
    }

    static func acMascot(_ layer: String, at center: CGPoint, scale: Double = 1, opacity: Double = 1) -> StageOverlay {
        let size = StageLayers.load(layer).size
        return StageOverlay(name: layer, origin: CGPoint(x: center.x - size.width * scale / 2, y: center.y - size.height * scale / 2),
                            opacity: opacity, scale: scale)
    }

    /// The activity chip follows the mascot (BlueCursorView anchors it at the buddy position).
    static func acChip(_ name: String, at mascot: CGPoint, in s: DesktopState, opacity: Double = 1) -> StageOverlay {
        StageOverlay(name: name, origin: s.bubbleOrigin(layer: name, side: [.topRight, .topLeft, .bottomRight, .bottomLeft], pad: 16, anchor: mascot),
                     opacity: opacity)
    }

    static func acStopPill(opacity: Double) -> StageOverlay {
        StageOverlay(name: "stop-pill-stop-only", origin: StarterGuides.stopPillOrigin, opacity: opacity)
    }

    /// The desk every Safari step starts from: the form behind, Notes in front with the user's pointer.
    static func acDesk(safari: String, indicator: Double, menubar: String = "ac-menubar-notes") -> DesktopState {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.menubar = menubar
        s.cursor = AC.pointerRest
        let pad = AC.windowPad
        s.windows = [StageOverlay(name: safari, origin: CGPoint(x: AC.safari.minX - pad, y: AC.safari.minY - pad))]
        if indicator > 0 {
            s.windows.append(StageOverlay(name: "ac-indicator-safari", origin: AC.indicatorOrigin(AC.safari), opacity: indicator))
        }
        s.windows.append(StageOverlay(name: "ac-notes", origin: CGPoint(x: AC.notes.minX - pad, y: AC.notes.minY - pad)))
        return s
    }

    static var acBuddy: CGPoint { DesktopState(cursor: AC.pointerRest).buddyPosition }

    static var acFirstActions: [AcAction] { [
        AcAction(element: AC.name, ring: "field", ringAt: 4.7, flyAt: 4.8, flyFor: 0.65),
        AcAction(element: AC.email, ring: "field", ringAt: 6.2, flyAt: 6.3, flyFor: 0.45),
    ] }

    // MARK: 1. Ask

    /// The English request is longer, and its bubble beside the pointer reaches x 1405; that camera pulls back a little so
    /// the whole bubble and the Safari window's left edge both fit.
    static var acAskCamera: Camera {
        StageLang.isEnglish ? Camera(zoom: 1.05, focus: CGPoint(x: 740, y: 410)) : Camera(zoom: 1.15, focus: CGPoint(x: 720, y: 410))
    }

    static let acAsk = GuideClip(duration: 8.0) { t in
        let run = acRun(t, acFirstActions, from: acBuddy)
        var s = acDesk(safari: "ac-safari-\(run.done)", indicator: easeOut(prog(t, 4.6, 0.25)))
        s.mascotTime = t
        if t < 4.75 {
            s.mascot = t < 0.5 ? .idle : (t < 3.3 ? .listening : .processing)
        }
        s.captureBorder = window(t, 0.5, 3.5, fade: 0.25)
        if t >= 0.7 && t < 3.5 {
            s.voice = prefixLayer("ac-voice", AC.voice, words: false, prog(t, 0.7, 2.0))
            s.voiceOpacity = 1 - prog(t, 3.25, 0.2)
        }
        if t >= 3.5 && t < 4.6 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 3.5, 4.6, fade: 0.15) }
        s.aboveHUD = [acStopPill(opacity: easeOut(prog(t, 3.5, 0.3)))] + run.overlays
        if t >= 4.6 {
            let chip = t < 6.2 ? "ac-chip-1" : "ac-chip-2"
            s.aboveHUD.append(acChip(chip, at: run.mascot, in: s, opacity: easeOut(prog(t, 4.6, 0.15))))
        }
        if t >= 4.75 { s.aboveHUD.append(acMascot("cursor-processing", at: run.mascot, scale: run.mascotScale)) }
        return GuideFrame(desktop: s, camera: acAskCamera, keys: pushToTalkKeys(t, show: 0.3, press: 0.5, release: 3.3, hide: 3.8))
    }

    // MARK: 2. Ring, flight, press

    static let acProgress = GuideClip(duration: 4.6) { t in
        let actions = [
            AcAction(element: AC.company, ring: "field", ringAt: 0.4, flyAt: 0.5, flyFor: 0.45),
            AcAction(element: AC.onsite, ring: "radio", ringAt: 2.0, flyAt: 2.1, flyFor: 0.5),
        ]
        let run = acRun(t, actions, from: AC.anchor(AC.email))
        var s = acDesk(safari: "ac-safari-\(2 + run.done)", indicator: 1)
        let chip = t < 0.4 ? "ac-chip-2" : (t < 2.0 ? "ac-chip-3" : "ac-chip-4")
        s.aboveHUD = [acStopPill(opacity: 1)] + run.overlays
            + [acChip(chip, at: run.mascot, in: s), acMascot("cursor-processing", at: run.mascot, scale: run.mascotScale)]
        return GuideFrame(desktop: s, camera: Camera(zoom: 2.0, focus: CGPoint(x: 450, y: 420)))
    }

    // MARK: 3. Border and tag

    static let acBorder = GuideClip.still {
        var s = acDesk(safari: "ac-safari-4", indicator: 1)
        let mascot = AC.anchor(AC.onsite)
        s.aboveHUD = [acStopPill(opacity: 1), acChip("ac-chip-4", at: mascot, in: s), acMascot("cursor-processing", at: mascot)]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.35, focus: CGPoint(x: 600, y: 370)))
    }

    // MARK: 4. Confirm, then the run ends

    /// The question panel is centered on the display's visible frame (`PickyMainQuestionPanelLayout.centeredFrame`).
    static var acQuestionOrigin: CGPoint {
        CGPoint(x: (DesktopState.size.width - AC.questionLayerSize.width) / 2, y: 26 + (DesktopState.size.height - 26 - AC.questionCardHeight) / 2 - 10)
    }

    static let acConfirm = GuideClip(duration: 6.8) { t in
        let submit = AcAction(element: AC.submit, ring: "submit", ringAt: 3.05, flyAt: 3.15, flyFor: 0.55)
        let run = acRun(t, [submit], from: AC.anchor(AC.onsite))
        let ended = 4.6
        // The page changes once the click lands; it is shown after the ring has faded so the ring never circles an empty spot.
        var s = acDesk(safari: t >= submit.dispatch + 0.5 ? "ac-safari-done" : "ac-safari-4", indicator: 1 - easeOut(prog(t, ended, 0.25)))
        let option = CGPoint(x: acQuestionOrigin.x + AC.questionContinue.x, y: acQuestionOrigin.y + AC.questionContinue.y)
        let send = CGPoint(x: acQuestionOrigin.x + AC.questionSubmit.x, y: acQuestionOrigin.y + AC.questionSubmit.y)
        s.cursor = t < 2.0 ? pointerPath(t, from: AC.pointerRest, to: option, start: 0.8, duration: 0.8)
            : pointerPath(t, from: option, to: send, start: 2.0, duration: 0.55)
        if t >= 1.7 && t < 2.15 { s.clickRipple = (option, prog(t, 1.7, 0.45)) }
        if t >= 2.7 && t < 3.15 { s.clickRipple = (send, prog(t, 2.7, 0.45)) }

        var above = [acStopPill(opacity: 1 - prog(t, 5.7, 0.3))] + run.overlays
        if t >= 0.3 && t < 3.0 {
            let p = easeOut(prog(t, 0.3, 0.25))
            let k = lerp(0.97, 1, p)
            above.append(StageOverlay(name: t >= 1.75 ? "ac-question-go" : "ac-question",
                                      origin: CGPoint(x: acQuestionOrigin.x + AC.questionLayerSize.width * (1 - k) / 2, y: acQuestionOrigin.y),
                                      opacity: p * (1 - prog(t, 2.8, 0.2)), scale: k))
        }
        // After the run the mascot flies back beside the pointer, which stayed where the user answered.
        let home = DesktopState(cursor: send).buddyPosition
        let back = acFlyBack(t, from: AC.anchor(AC.submit), to: home, start: 4.75)
        let mascot = t < 4.75 ? run.mascot : back.0
        let chip = t < 3.05 ? "ac-chip-5" : "ac-chip-6"
        above.append(acChip(chip, at: mascot, in: s, opacity: 1 - prog(t, ended, 0.2)))
        above.append(acMascot(t >= 5.9 ? "cursor-idle" : "cursor-processing", at: mascot, scale: t < 4.75 ? run.mascotScale : back.1))
        s.aboveHUD = above
        // High enough that the whole stop pill (y 64–116) is in the frame, not a sliver of its bottom edge.
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.4, focus: CGPoint(x: 610, y: 380)))
    }

    // MARK: 5. Take over

    static let acTakeOver = GuideClip(duration: 4.8) { t in
        let email = AcAction(element: AC.email, ring: "field", ringAt: -0.1, flyAt: 0.05, flyFor: 0.5)
        let run = acRun(t, [email], from: AC.anchor(AC.name))
        let clicked = t >= 2.0
        let stopped = 2.25
        var s = acDesk(safari: clicked ? "ac-safari-2-focus" : "ac-safari-\(1 + run.done)",
                       indicator: 1 - easeOut(prog(t, stopped, 0.25)), menubar: clicked ? "menubar" : "ac-menubar-notes")
        let target = CGPoint(x: AC.company.minX + 150, y: AC.company.midY)
        s.cursor = pointerPath(t, from: AC.pointerRest, to: target, start: 1.0, duration: 0.9)
        if t >= 1.95 && t < 2.4 { s.clickRipple = (target, prog(t, 1.95, 0.45)) }
        let back = acFlyBack(t, from: AC.anchor(AC.email), to: DesktopState(cursor: target).buddyPosition, start: 2.4)
        let mascot = t < 2.4 ? run.mascot : back.0
        s.aboveHUD = [acStopPill(opacity: 1 - prog(t, 3.6, 0.3))] + run.overlays + [
            acChip("ac-chip-2", at: mascot, in: s, opacity: 1 - prog(t, stopped, 0.2)),
            acMascot(t >= 3.8 ? "cursor-idle" : "cursor-processing", at: mascot, scale: t < 2.4 ? run.mascotScale : back.1),
        ]
        // Wide enough for the Stop pill at the top of the screen, which the caption points at.
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.2, focus: CGPoint(x: 650, y: 392)))
    }

    // MARK: 6. Chrome

    /// Chrome asks whether to allow the connection: Picky's corner card counts down, presses Allow, and goes; then Picky works
    /// in the front tab (its window gets the border) and in a background tab (only the chip says so). The countdown runs a
    /// little faster than real seconds so the page part fits.
    static let acChrome = GuideClip(duration: 8.6) { t in
        var s = DesktopState()
        s.showBrowser = false
        // The card has the top-right corner to itself, as while the dock is hidden.
        s.dock = "bg-al-none"
        s.menubar = "ac-menubar-chrome"
        s.cursor = CGPoint(x: 900, y: 590)
        s.mascot = .processing
        s.mascotTime = t
        let pad = AC.windowPad
        let tick = 0.6
        let allowed = 0.3 + tick * Double(AC.autoAllowSeconds)
        let work = allowed + 1.1
        let page = t < work + 0.1 ? "ac-chrome-1" : (t < work + 2.4 ? "ac-chrome-2" : "ac-chrome-3")
        s.windows = [StageOverlay(name: page, origin: CGPoint(x: AC.chrome.minX - pad, y: AC.chrome.minY - pad))]
        // A command on the front tab marks its window for 4 seconds (shortened here); one on a background tab only changes the chip.
        let front = window(t, work, work + 2.3, fade: 0.2)
        if front > 0 { s.windows.append(StageOverlay(name: "ac-indicator-chrome", origin: AC.indicatorOrigin(AC.chrome), opacity: front)) }
        if t >= work && t < work + 2.3 { s.chips = "ac-chip-chrome"; s.chipsOpacity = front }
        if t >= work + 2.4 { s.chips = "ac-chip-chrome-bg"; s.chipsOpacity = window(t, work + 2.4, work + 5, fade: 0.2) }
        s.aboveHUD = [acStopPill(opacity: 1)]
        if t >= 0.2 && t < allowed + 1.0 {
            let card = t < allowed ? "ac-autoallow-\(max(1, AC.autoAllowSeconds - Int((t - 0.3) / tick)))" : "ac-autoallow-allowed"
            let appear = easeOut(prog(t, 0.2, 0.25))
            s.aboveHUD.append(StageOverlay(name: card, origin: cornerPanelOrigin(card), opacity: appear * (1 - prog(t, allowed + 0.75, 0.25))))
        }
        // The card's corner first, then the page: a quick move, since every frame of a camera move is a new picture.
        let toPage = easeInOut(prog(t, allowed + 0.55, 0.3))
        return GuideFrame(desktop: s, camera: Camera.mix(Camera(zoom: 1.6, focus: CGPoint(x: 1180, y: 281)),
                                                         Camera(zoom: 1.2, focus: CGPoint(x: 640, y: 400)), toPage))
    }

    // MARK: 7. Settings

    static let acHubOrigin = CGPoint(x: 290, y: 90)

    static let acSettings = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.cursor = CGPoint(x: acHubOrigin.x + AC.hubAddButton.x, y: acHubOrigin.y + AC.hubAddButton.y)
        s.windows = [StageOverlay(name: "ac-hub-settings", origin: acHubOrigin)]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.38, focus: CGPoint(x: 800, y: 355)))
    }
}

extension IntermediateGuides.AC {
    /// Read from the rendered question layer (panel-local points): the Continue option and Submit.
    static let questionContinue = CGPoint(x: 110, y: 134)
    static let questionSubmit = CGPoint(x: 331, y: 232)
    /// The panel's height inside `questionLayerSize` (card plus shadow outset), for centering.
    static let questionCardHeight: CGFloat = 250
    /// "Add app…" (window-local points) of Apps Picky won't operate, below the Chrome row (measured on `ac-hub-settings`; the English Chrome
    /// description wraps one line longer).
    static var hubAddButton: CGPoint { CGPoint(x: 962, y: StageLang.isEnglish ? 419 : 404) }
}
