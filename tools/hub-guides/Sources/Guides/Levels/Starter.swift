// 입문 (starter) guides.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum StarterGuides {
    static var all: [GuideDefinition] { [
        GuideDefinition(
            id: "voice",
            level: .starter,
            title: (ko: "말로 물어보기", en: "Ask by voice"),
            summary: (ko: "보고 있는 화면에 대해 말로 묻고, 답을 화면 위에서 받아요.",
                      en: "Ask out loud about what's on screen and get the answer right on it."),
            steps: [
                .init(clip: voiceSpeak, caption: (
                    ko: "눌러서 말하기 단축키(기본값 Control + Option)를 누른 채 말하고, 손을 떼면 보내요. 보고 있는 앱과 창, 선택한 텍스트, 스크린샷이 요청과 함께 가요.",
                    en: "Hold the Push-to-Talk shortcut (Control + Option by default) and talk, then let go to send. Your active app and window, selected text, and a screenshot go with the request.")),
                .init(clip: voiceAnswer, caption: (
                    ko: "답은 커서 옆 말풍선으로 와요. 번역처럼 화면의 특정 부분을 가리키는 답은 원문 옆에 번호 카드로 붙어요.",
                    en: "The reply appears in a bubble beside your cursor. When an answer points at part of the screen, like a translation, numbered cards attach next to the original.")),
            ]
        ),
        GuideDefinition(
            id: "quick-input",
            level: .starter,
            title: (ko: "글로 물어보기", en: "Ask by typing"),
            summary: (ko: "말하기 어려울 땐 커서 옆 입력창에 적어서 보내요.",
                      en: "When you can't talk, type into a box beside your cursor."),
            steps: [
                .init(clip: quickInput, caption: (
                    ko: "빠른 입력 단축키(기본값 Control 두 번)를 누르면 커서 옆에 입력창이 열려요. Return으로 보내면 음성 입력처럼 화면 정보도 함께 가요. 닫으려면 Esc를 눌러요.",
                    en: "Press the Quick Input shortcut (double-tap Control by default) to open a text box beside your cursor. Press Return to send; your screen context goes with it, just like voice. Press Escape to close.")),
            ]
        ),
        GuideDefinition(
            id: "pickle",
            level: .starter,
            title: (ko: "오래 걸리는 일은 Pickle에게", en: "Hand long work to a Pickle"),
            summary: (ko: "별도 Pi 세션에 일을 맡기고 Dock에서 진행 상황을 확인해요.",
                      en: "Give work to its own Pi session and follow it from the Dock."),
            steps: [
                .init(clip: pickleAsk, caption: (
                    ko: "Pickle에게 맡겨 달라고 하면 Picky가 새 Pickle을 만들어 Dock에 추가해요. 코드 수정처럼 오래 걸리는 일은 Picky가 먼저 맡길지 물어봐요.",
                    en: "Ask Picky to hand something to a Pickle and it creates a new Pickle in the Dock. For longer work like code changes, Picky asks first whether to hand it off.")),
                .init(clip: pickleOpen, caption: (
                    ko: "Dock에서 Pickle을 누르면 대화 카드가 열려요. 답변과 도구 실행 기록을 보면서 바로 후속 요청을 보낼 수 있어요.",
                    en: "Click a Pickle in the Dock to open its conversation card. Follow its replies and tool runs, and send a follow-up right there.")),
                .init(clip: pickleDone, caption: (
                    ko: "끝나면 Dock 아이콘 색으로 상태를 알려줘요. 입력을 기다리거나 실패한 Pickle은 줄 끝에 점이 붙어요.",
                    en: "When it finishes, the Dock icon's color shows the result. A Pickle that needs input or failed also gets a dot at the end of its row.")),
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
