// The Hub guide feed. Add or edit a guide here, then run
// `tools/hub-guides/render-hub-guides.sh`; it rewrites
// `Picky/Resources/hub-guides.json` and the media under `HubGuides/`.
// Captions must match current behavior in `docs/user-manual.md`.
import Foundation
@testable import Picky

struct GuideDefinition {
    struct Step {
        let clip: GuideClip
        let caption: (ko: String, en: String)
    }

    let id: String
    let kind: PickyHubGuideEntry.Kind
    let title: (ko: String, en: String)
    let summary: (ko: String, en: String)
    /// `yyyy-MM-dd`; the feed shows newest first.
    let publishedOn: String
    let steps: [Step]

    func mediaName(step index: Int, english: Bool) -> String {
        let ext = steps[index].clip.stillTime == nil ? "gif" : "png"
        return "guide-\(id)-\(index + 1)-\(english ? "en" : "ko").\(ext)"
    }

    var entry: PickyHubGuideEntry {
        PickyHubGuideEntry(
            id: id, kind: kind,
            title: .init(en: title.en, ko: title.ko),
            summary: .init(en: summary.en, ko: summary.ko),
            publishedOn: publishedOn,
            steps: steps.indices.map { index in
                .init(media: .init(en: mediaName(step: index, english: true), ko: mediaName(step: index, english: false)),
                      caption: .init(en: steps[index].caption.en, ko: steps[index].caption.ko))
            }
        )
    }
}

@MainActor
enum GuideCatalog {
    static let guides: [GuideDefinition] = [
        GuideDefinition(
            id: "voice",
            kind: .guide,
            title: (ko: "말로 물어보기", en: "Ask by voice"),
            summary: (ko: "보고 있는 화면에 대해 말로 묻고, 답을 화면 위에서 받아요.",
                      en: "Ask out loud about what's on screen and get the answer right on it."),
            publishedOn: "2026-10-12",
            steps: [
                .init(clip: GuideClips.voiceSpeak, caption: (
                    ko: "눌러서 말하기 단축키(기본값 Control + Option)를 누른 채 말하고, 손을 떼면 보내요. 보고 있는 앱과 창, 선택한 텍스트, 스크린샷이 요청과 함께 가요.",
                    en: "Hold the Push-to-Talk shortcut (Control + Option by default) and talk, then let go to send. Your active app and window, selected text, and a screenshot go with the request.")),
                .init(clip: GuideClips.voiceAnswer, caption: (
                    ko: "답은 커서 옆 말풍선으로 와요. 번역처럼 화면의 특정 부분을 가리키는 답은 원문 옆에 번호 카드로 붙어요.",
                    en: "The reply appears in a bubble beside your cursor. When an answer points at part of the screen, like a translation, numbered cards attach next to the original.")),
            ]
        ),
        GuideDefinition(
            id: "quick-input",
            kind: .guide,
            title: (ko: "글로 물어보기", en: "Ask by typing"),
            summary: (ko: "말하기 어려울 땐 커서 옆 입력창에 적어서 보내요.",
                      en: "When you can't talk, type into a box beside your cursor."),
            publishedOn: "2026-10-11",
            steps: [
                .init(clip: GuideClips.quickInput, caption: (
                    ko: "빠른 입력 단축키(기본값 Control 두 번)를 누르면 커서 옆에 입력창이 열려요. Return으로 보내면 음성 입력처럼 화면 정보도 함께 가요. 닫으려면 Esc를 눌러요.",
                    en: "Press the Quick Input shortcut (double-tap Control by default) to open a text box beside your cursor. Press Return to send; your screen context goes with it, just like voice. Press Escape to close.")),
            ]
        ),
        GuideDefinition(
            id: "pickle",
            kind: .guide,
            title: (ko: "오래 걸리는 일은 Pickle에게", en: "Hand long work to a Pickle"),
            summary: (ko: "별도 Pi 세션에 일을 맡기고 Dock에서 진행 상황을 확인해요.",
                      en: "Give work to its own Pi session and follow it from the Dock."),
            publishedOn: "2026-10-10",
            steps: [
                .init(clip: GuideClips.pickleAsk, caption: (
                    ko: "Pickle에게 맡겨 달라고 하면 Picky가 새 Pickle을 만들어 Dock에 추가해요. 코드 수정처럼 오래 걸리는 일은 Picky가 먼저 맡길지 물어봐요.",
                    en: "Ask Picky to hand something to a Pickle and it creates a new Pickle in the Dock. For longer work like code changes, Picky asks first whether to hand it off.")),
                .init(clip: GuideClips.pickleOpen, caption: (
                    ko: "Dock에서 Pickle을 누르면 대화 카드가 열려요. 답변과 도구 실행 기록을 보면서 바로 후속 요청을 보낼 수 있어요.",
                    en: "Click a Pickle in the Dock to open its conversation card. Follow its replies and tool runs, and send a follow-up right there.")),
                .init(clip: GuideClips.pickleDone, caption: (
                    ko: "끝나면 Dock 아이콘 색으로 상태를 알려줘요. 입력을 기다리거나 실패한 Pickle은 줄 끝에 점이 붙어요.",
                    en: "When it finishes, the Dock icon's color shows the result. A Pickle that needs input or failed also gets a dot at the end of its row.")),
            ]
        ),
    ]
}
