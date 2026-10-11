// 중급 (intermediate) guides.
//
// Layers and clips for each guide live beside this file:
//   IntermediateArm.swift, IntermediateAttach.swift, IntermediateResults.swift,
//   IntermediateQuickStart.swift, IntermediatePlugins.swift
// `IntermediateSupport.swift` holds the shared stores and card/Dock helpers.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum IntermediateGuides {
    static var all: [GuideDefinition] { [
        GuideDefinition(
            id: "arm-pickle",
            level: .intermediate,
            title: (ko: "다음 입력을 특정 Pickle로 보내기", en: "Send your next input to one Pickle"),
            summary: (ko: "음성이나 빠른 입력을 Picky 대신 내가 고른 Pickle에게 바로 보내요.",
                      en: "Send a voice or Quick Input request straight to the Pickle you choose instead of Picky."),
            steps: [
                .init(clip: armOnce, caption: (
                    ko: "Pickle 카드 머리글의 Pickle 배지를 한 번 누르거나 Cmd + K를 눌러요. 입력창에 '다음 Picky 음성 또는 빠른 텍스트 입력을 이 Pickle로 보내요'가 뜨고, 눌러서 말하기나 빠른 입력으로 보낸 첫 요청이 화면 정보와 함께 그 Pickle로 가요. 한 번 보내면 대상은 풀려요.",
                    en: "Click the Pickle badge in the card header once, or press Cmd + K. The composer says \"The next Picky voice or quick text input goes to this Pickle\", and the first request you send with Push-to-Talk or Quick Input goes to that Pickle along with your screen context. The target clears after one delivery.")),
                .init(clip: armPin, caption: (
                    ko: "계속 이 Pickle로 보내려면 배지를 약 1초 길게 눌러요. 배지에 자물쇠가 붙고 Dock 행에 핀이 떠요. 배지를 다시 누르면 풀려요.",
                    en: "To keep sending to this Pickle, press and hold the badge for about one second. A lock appears on the badge and a pin on its Dock row. Click the badge again to unpin.")),
                .init(clip: armDockMenu, caption: (
                    ko: "Dock에서 Pickle 아이콘을 오른쪽 클릭(또는 Control-클릭)해도 돼요. 'Picky 입력을 이 Pickle에 고정'은 계속, '다음 Picky 입력을 이 Pickle로 보내기'는 한 번만 보내요. 고정을 풀 땐 'Picky 입력 고정 해제'를 골라요.",
                    en: "You can also right-click (or Control-click) a Pickle icon in the Dock. \"Pin Picky Input to This Pickle\" keeps routing there, and \"Send Next Picky Input to This Pickle\" does it once. To stop, choose \"Unpin Picky Input\".")),
            ]
        ),
        GuideDefinition(
            id: "attach-mention",
            level: .intermediate,
            title: (ko: "파일 첨부와 @·/ 자동완성", en: "Attach files, and use @ and / suggestions"),
            summary: (ko: "파일을 끌어다 놓고, @로 파일을, /로 명령을 빠르게 넣어요.",
                      en: "Drop in files, then pick files with @ and commands with /."),
            steps: [
                .init(clip: attachDrop, caption: (
                    ko: "파일이나 스크린샷을 Pickle 카드 위에 끌어다 놓으면 입력창에 파일 이름이 첨부 칩으로 붙어요. 칩은 보내기 전에 지울 수 있고, 보낼 때 파일 경로가 메시지에 붙어요.",
                    en: "Drop files or screenshots anywhere on a Pickle card and their names appear as attachment chips in the composer. You can remove a chip before sending, and the file paths are added to your message when you send.")),
                .init(clip: attachMention, caption: (
                    ko: "입력창에 @를 치면 이 Pickle의 작업 폴더 기준 파일 제안이 떠요. 위·아래 키로 고르고 Tab이나 Return으로 넣어요. 파일 검색에는 fd가 필요해요.",
                    en: "Type @ in the composer to see files relative to the Pickle's working folder. Move with Up and Down, then press Tab or Return to insert one. File search needs fd.")),
                .init(clip: attachSlash, caption: (
                    ko: "/를 치면 Pi와 확장이 제공하는 슬래시 명령 제안이 떠요. Picky 자체 명령(Pi 세션 파일이 생기면 보이는 /tree 등)도 함께 보여요. 위·아래 키로 고르고 Tab이나 Return으로 넣고, Esc로 닫아요.",
                    en: "Type / to see slash commands from Pi and its extensions, plus Picky's own, such as /tree once the Pickle has a Pi session file. Choose with Up and Down, insert with Tab or Return, and dismiss with Escape.")),
            ]
        ),
        GuideDefinition(
            id: "results",
            level: .intermediate,
            title: (ko: "결과물 확인하기", en: "Check the results"),
            summary: (ko: "끝난 Pickle의 답을 보고서로 읽고, 어떤 도구를 썼는지 확인해요.",
                      en: "Read a finished Pickle's reply as a report and see which tools it ran."),
            steps: [
                .init(clip: resultsReport, caption: (
                    ko: "Pickle 카드가 열려 있을 때 Cmd + R을 누르면 가장 최근 답변이 별도 창의 보고서로 열려요. Markdown이 그대로 렌더돼요.",
                    en: "With a Pickle card open, press Cmd + R to open its latest reply as a report in its own window, with the Markdown rendered.")),
                .init(clip: resultsOutline, caption: (
                    ko: "제목이 둘 이상인 보고서에서는 Cmd + Shift + O로 목차를 열고 닫아요. Cmd + F로 검색하고, 복사 버튼으로 Markdown을 가져갈 수 있어요.",
                    en: "When a report has two or more headings, Cmd + Shift + O shows or hides its outline. Cmd + F searches the report, and Copy puts its Markdown on your clipboard.")),
                .init(clip: resultsHistory, caption: (
                    ko: "카드의 작업 요약을 누르면 도구 실행 내역 창이 열려요. read, bash, edit 같은 호출이 상태와 함께 나오고, 파일을 바꾼 edit 호출은 파일 경로를 제목으로 보여줘요.",
                    en: "Click the activity summary in the card to open Tool History in its own window. Calls like read, bash, and edit are listed with their status, and an edit call shows the file path it changed.")),
            ]
        ),
        GuideDefinition(
            id: "quick-start",
            level: .intermediate,
            title: (ko: "빠른 시작으로 첫 작업", en: "Start your first task from Quick Start"),
            summary: (ko: "Hub의 빠른 시작에서 작업을 고르면 Picky가 필요한 내용을 하나씩 물어봐요.",
                      en: "Pick a task in Hub Quick Start and Picky asks for what it needs, one question at a time."),
            steps: [
                .init(clip: qsHub, caption: (
                    ko: "Hub의 빠른 시작에서 하고 싶은 작업을 골라 시작하기를 눌러요. 폴더를 직접 정하려면 '다른 폴더에서 시작…'을 눌러요. 앱 사용법 배우기만 새 Pickle 대신 Picky 대화에서 진행돼요.",
                    en: "In Hub Quick Start, choose a task and click Start. To pick the folder yourself, click \"Start in another folder…\". Only Learn an app runs in your Picky conversation instead of a new Pickle.")),
                .init(clip: qsPickle, caption: (
                    ko: "새 Pickle이 열리고 질문을 하나씩 물어봐요. 선택지를 눌러 답하면 되고, 파일을 만들기 전에 저장할 폴더를 먼저 확인해요.",
                    en: "A new Pickle opens and asks its questions one at a time. Answer by choosing an option, and it confirms where to save before it creates any files.")),
            ]
        ),
        GuideDefinition(
            id: "plugins",
            level: .intermediate,
            title: (ko: "플러그인 설치", en: "Install a plugin"),
            summary: (ko: "Hub에서 필요한 기능을 찾아 설치하면 실행 중인 세션에도 바로 적용돼요.",
                      en: "Find a capability in Hub and install it; live sessions pick it up right away."),
            steps: [
                .init(clip: pluginOpen, caption: (
                    ko: "Hub의 플러그인 페이지에서 필요한 기능을 찾아요. 이름이나 명령으로 검색하고 분류로 걸러낼 수 있어요. 카드의 '상세 보기'를 누르면 설명과 사용 예가 열려요.",
                    en: "Find a capability on the Plugins page in Hub. Search by name or command, or filter by category. Click \"View details\" on a card to see what it does and when to use it.")),
                .init(clip: pluginInstall, caption: (
                    ko: "'설치'를 누르면 설치돼요. 같은 이름의 도구나 스킬이 이미 있으면 설치 대신 '중복' 표시와 '중복 제거' 버튼이 떠요.",
                    en: "Click Install. If a tool or skill with the same name already exists, Hub flags the duplicate and offers Remove duplicates instead of Install.")),
                .init(clip: pluginDone, caption: (
                    ko: "설치가 끝나면 카드에 '설치됨'이 떠요. 변경은 Picky와 실행 중인 모든 Pickle에 자동으로 적용돼요. 일하는 중인 세션은 현재 응답이 끝난 뒤에 적용돼서 작업이 끊기지 않아요.",
                    en: "When it finishes, the card shows \"Installed\". The change applies to Picky and every live Pickle automatically. A session that is working picks it up when its current turn ends, so no work is aborted.")),
            ]
        ),
    ] }

    static func renderLayers(hub: StageHubFixture) throws {
        try renderArmLayers()
        try renderAttachLayers()
        try renderResultsLayers()
        try renderQuickStartLayers(hub: hub)
        try renderPluginLayers(hub: hub)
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
