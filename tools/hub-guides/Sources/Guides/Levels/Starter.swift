// 입문 (starter) guides.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum StarterGuides {
    static var all: [GuideDefinition] { [
        GuideDefinition(
            id: "voice",
            steps: [
                .init(clip: voiceSpeak),
                .init(clip: voiceAnswer),
            ]
        ),
        GuideDefinition(
            id: "quick-input",
            steps: [
                .init(clip: quickInput),
            ]
        ),
        GuideDefinition(
            id: "pickle",
            steps: [
                .init(clip: pickleAsk),
                .init(clip: pickleOpen),
                .init(clip: pickleDone),
            ]
        )
    ] + extraGuides }

    /// Layers only these guides use. Shared desktop, Dock, card, cursor, and
    /// Quick Input layers come from `StageLayerSet`.
    static func renderLayers(hub: StageHubFixture) throws {
        try renderExtraLayers(hub: hub)
    }

    static let pTranslate = CGPoint(x: 560, y: 470)
    static let pDelegate = CGPoint(x: 1010, y: 330)
    static let pDockRow = CGPoint(x: 1515, y: 78)
    static let pAfterClick = CGPoint(x: 1040, y: 700)

    // MARK: Ask by voice

    static let voiceSpeak = GuideClip(duration: 6.4) { t in
        var s = DesktopState()
        s.cursor = pTranslate
        s.mascotTime = t
        s.mascot = t < 0.7 ? .idle : (t < 3.4 ? .listening : .processing)
        s.captureBorder = window(t, 0.7, 4.0, fade: 0.25)
        if t >= 0.9 {
            s.voice = prefixLayer("voice-translate", GuideCopy.voiceTranslate, words: false, prog(t, 0.9, 1.6))
            s.voiceOpacity = 1 - prog(t, 5.6, 0.3)
        }
        if t >= 3.7 { s.chips = "chips-thinking"; s.chipsOpacity = prog(t, 3.7, 0.2) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 600, y: 400)),
                          keys: pushToTalkKeys(t, show: 0.2, press: 0.7, release: 3.4, hide: 4.0))
    }

    static let voiceAnswer = GuideClip(duration: 6.0) { t in
        var s = DesktopState()
        s.cursor = pTranslate
        s.mascotTime = t
        s.mascot = .responding
        s.reply = prefixLayer("reply-translate", GuideCopy.replyTranslate, words: true, prog(t, 0.2, 1.4))
        let step = 0.38
        let count = min(StageLandingPage.blocks.count, Int(max(0, t - 0.3) / step) + 1)
        s.annotations = "annot-\(count)"
        s.annotationsPrevious = count > 1 ? "annot-\(count - 1)" : nil
        s.annotationsMix = easeOut(prog(t, 0.3 + Double(count - 1) * step, 0.22))
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.14, focus: CGPoint(x: 600, y: 380)))
    }

    // MARK: Ask by typing

    static let quickInput = GuideClip(duration: 7.6) { t in
        var s = DesktopState()
        s.cursor = CGPoint(x: 560, y: 430)
        s.mascotTime = t
        s.mascot = t < 4.2 ? .idle : (t < 5.2 ? .processing : .responding)
        if t >= 0.95 && t < 4.5 {
            s.quickInput = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.2, 0.25))
            let typed = prog(t, 1.4, 1.8)
            s.quickInputLayer = typed <= 0 ? "quick-input-0"
                : prefixLayer("quick-input", GuideCopy.quickInputDraft, words: false, typed)
            s.captureBorder = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.6, 0.3))
        }
        if t >= 4.3 && t < 5.4 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 4.3, 5.4, fade: 0.2) }
        if t >= 5.2 {
            s.reply = prefixLayer("reply-quick", GuideCopy.replyQuick, words: true, prog(t, 5.2, 1.2))
        }
        var keys: GuideKeycaps.Spec?
        if t >= 0.1 && t < 1.4 {
            let tapped = (t >= 0.45 && t < 0.6) || (t >= 0.75 && t < 0.9)
            keys = .init(keys: [("⌃", "control")], pressed: tapped, status: tr("두 번", "twice"),
                         opacity: window(t, 0.1, 1.4, fade: 0.2))
        } else if t >= 3.6 && t < 4.6 {
            keys = .init(keys: [("↩", "return")], pressed: t >= 3.95 && t < 4.15, status: nil,
                         opacity: window(t, 3.6, 4.6, fade: 0.2))
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 620, y: 430)), keys: keys)
    }

    // MARK: Hand work to a Pickle

    static let pickleAsk = GuideClip(duration: 7.4) { t in
        var s = DesktopState()
        s.cursor = pDelegate
        s.mascotTime = t
        s.mascot = t < 0.6 ? .idle : (t < 3.0 ? .listening : (t < 3.8 ? .processing : .responding))
        s.captureBorder = window(t, 0.6, 3.5, fade: 0.25)
        if t >= 0.8 && t < 3.9 {
            s.voice = prefixLayer("voice-delegate", GuideCopy.voiceDelegate, words: false, prog(t, 0.8, 1.6))
            s.voiceOpacity = 1 - prog(t, 3.7, 0.2)
        }
        if t >= 3.1 && t < 3.9 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 3.1, 3.9, fade: 0.15) }
        if t >= 3.8 {
            s.reply = prefixLayer("reply-delegate", GuideCopy.replyDelegate, words: true, prog(t, 3.8, 0.7))
        }
        s.dock = t < 4.6 ? "dock-pre-collapsed" : "dock-new-collapsed"
        if t >= 4.6 { s.dockPrevious = "dock-pre-collapsed"; s.dockMix = easeOut(prog(t, 4.6, 0.35)) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.2, focus: CGPoint(x: 1120, y: 330)),
                          keys: pushToTalkKeys(t, show: 0.1, press: 0.6, release: 3.0, hide: 3.5))
    }

    static let pickleOpen = GuideClip(duration: 7.0) { t in
        var s = DesktopState()
        s.mascot = nil
        let reach = easeInOut(prog(t, 0.2, 0.9))
        let leave = easeInOut(prog(t, 1.7, 0.7))
        let arc = sin(reach * .pi) * 40
        s.cursor = leave > 0 ? lerp(pDockRow, pAfterClick, leave)
            : CGPoint(x: lerp(pDelegate.x, pDockRow.x, reach), y: lerp(pDelegate.y, pDockRow.y, reach) - arc)
        // The dock widens under the pointer, then the clicked Pickle opens.
        if t < 1.0 {
            s.dock = "dock-new-collapsed"
        } else if t < 1.3 {
            s.dock = "dock-new"; s.dockPrevious = "dock-new-collapsed"; s.dockMix = easeOut(prog(t, 1.0, 0.2))
        } else {
            s.dock = "dock-open"; s.dockPrevious = "dock-new"; s.dockMix = easeOut(prog(t, 1.3, 0.2))
        }
        if t >= 1.2 && t < 1.65 { s.clickRipple = (pDockRow, prog(t, 1.2, 0.45)) }
        if t >= 1.3 {
            let count = min(StageFixtures.loginMessages.count, Int((t - 1.4) / 0.7) + 1)
            s.card = "card-\(max(1, count))"
            s.cardPrevious = count > 1 ? "card-\(count - 1)" : nil
            s.cardMix = easeOut(prog(t, 1.4 + Double(max(0, count - 1)) * 0.7, 0.15))
            s.cardIn = prog(t, 1.3, 0.45)
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1240, y: 390)))
    }

    static let pickleDone = GuideClip(duration: 0, stillTime: 0) { _ in
        var s = DesktopState()
        s.mascot = nil
        s.cursor = pAfterClick
        s.dock = "dock-done"
        s.card = "card-done"
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1240, y: 390)))
    }
}
