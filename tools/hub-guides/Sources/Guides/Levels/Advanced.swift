// 고급 (advanced) guides.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum AdvancedGuides {
    static var all: [GuideDefinition] { [
        GuideDefinition(
            id: "teach-rules",
            level: .advanced,
            title: (ko: "Picky에게 규칙 가르치기", en: "Teach Picky a rule"),
            summary: (ko: "계속 지켜 줬으면 하는 규칙을 말하면 Picky가 AGENTS.md에 적어 둬요.",
                      en: "Tell Picky a rule to keep, and it writes the rule into AGENTS.md."),
            steps: [
                .init(clip: ruleSpeak, caption: (
                    ko: "눌러서 말하기 단축키(기본값 Control + Option)를 누른 채, 계속 지켜 줬으면 하는 규칙을 말해요. 예를 들면 \"앞으로 picky 레포 얘기하면 ~/Projects/picky에서 Pickle 시작해줘\"처럼요.",
                    en: "Hold the Push-to-Talk shortcut (Control + Option by default) and say a rule you want kept, such as \"From now on, when I mention the picky repo, start the Pickle in ~/Projects/picky\".")),
                .init(clip: ruleReply, caption: (
                    ko: "Picky는 이번 요청에 규칙을 따르면서 AGENTS.md에 규칙을 적고, 어느 섹션을 바꿨는지 알려줘요. Pickle을 어떻게 돌릴지에 관한 규칙은 Pickle execution 섹션에 들어가요.",
                    en: "Picky follows the rule for this request, writes it into AGENTS.md, and tells you which section changed. Rules about how to run a Pickle go under the Pickle execution section.")),
                .init(clip: ruleFile, caption: (
                    ko: "규칙은 Picky 작업 폴더의 AGENTS.md(기본 위치 ~/Library/Application Support/Picky/Workspace)에 남고, 다음 메인 세션부터 자동으로 적용돼요. 이 파일은 직접 열어 고쳐도 돼요.",
                    en: "The rule stays in AGENTS.md in Picky's workspace (~/Library/Application Support/Picky/Workspace by default) and applies from the next main session. You can also open and edit the file yourself.")),
            ]
        ),
        GuideDefinition(
            id: "terminal-resume",
            level: .advanced,
            title: (ko: "터미널로 이어가기", en: "Continue in your terminal"),
            summary: (ko: "Pickle의 Pi 세션을 내 터미널에서 이어 쓰고, 한 일을 카드로 가져와요.",
                      en: "Continue a Pickle's Pi session in your own terminal, then bring the work back to its card."),
            steps: [
                .init(clip: resumeCopy, caption: (
                    ko: "Pickle 카드 오른쪽 위의 ⋯ 메뉴에서 재개 명령 복사를 눌러요. Pi 세션 파일이 있는 Pickle이면 `cd <작업 폴더> && pi --session <파일>` 명령이 클립보드에 복사돼요.",
                    en: "Open the ⋯ menu at the top right of the Pickle card and choose Copy resume command. For a Pickle with a Pi session file, `cd <working folder> && pi --session <file>` goes to your clipboard.")),
                .init(clip: resumeTerminal, caption: (
                    ko: "복사한 명령을 터미널에 붙여 넣으면 같은 Pi 세션을 Pi TUI에서 이어서 쓸 수 있어요.",
                    en: "Paste the command into your own terminal to keep working in the same Pi session in the Pi TUI.")),
                .init(clip: resumeSync, caption: (
                    ko: "다시 카드로 돌아와 ⋯ 메뉴의 Pi 세션에서 동기화를 눌러요. 터미널에서 나눈 대화가 카드로 들어오고, 몇 개를 가져왔는지 알려줘요.",
                    en: "Back on the card, choose Sync from Pi session in the ⋯ menu. The conversation from the terminal comes into the card, and Picky says how many messages it added.")),
            ]
        ),
        GuideDefinition(
            id: "scheduled-jobs",
            level: .advanced,
            title: (ko: "예약 작업", en: "Scheduled jobs"),
            summary: (ko: "반복 일정을 말로 만들고, Hub 캘린더에서 실행 기록과 예정을 확인해요.",
                      en: "Create a recurring job by asking, then check its runs and plan in the Hub calendar."),
            steps: [
                .init(clip: scheduleAsk, caption: (
                    ko: "Cron 플러그인이 설치돼 있으면 Picky에게 반복 일정을 말이나 글로 알려 주세요. 예약 작업은 대화로 만들고 관리해요.",
                    en: "With the Cron plugin installed, tell Picky a recurring schedule by voice or text. You create and manage scheduled jobs by talking to Picky.")),
                .init(clip: scheduleCalendar, caption: (
                    ko: "Hub의 예약 캘린더를 열어요. 기본 화면 작업별은 작업마다 한 줄씩 보여줘요. 실행한 기록은 날짜 칸에 색으로 남고, 다음 예약은 파란 테두리, 그 뒤의 예상 실행은 점선 칸으로 보여요.",
                    en: "Open Schedule in Hub. The default By job view shows one row per job. Recorded runs are colored on each day, the next scheduled run has a blue outline, and later estimated runs are dashed.")),
                .init(clip: scheduleDetail, caption: (
                    ko: "칸을 누르면 그날의 실행 기록이 열리고, 항목을 누르면 그 실행의 작업 지침을 읽고 복사할 수 있어요. 이 캘린더는 읽기 전용이라 일정은 Picky에게 말해서 바꿔요.",
                    en: "Click a mark to see that day's runs, then click an entry to read and copy that run's instructions. The calendar is read-only, so ask Picky to change a schedule.")),
            ]
        ),
        GuideDefinition(
            id: "mcp-servers",
            level: .advanced,
            title: (ko: "MCP 서버 연결", en: "Connect an MCP server"),
            summary: (ko: "MCP 서버를 추가하고, 메인 Picky만 쓰게 할지 정해요.",
                      en: "Add an MCP server and choose whether only main Picky can use it."),
            steps: [
                .init(clip: mcpList, caption: (
                    ko: "Hub의 플러그인에서 MCP 서버 탭을 열고 서버 추가를 눌러요. 서버 항목 하나와 이름을 넣거나, 다른 앱의 mcpServers 블록을 통째로 붙여 넣을 수 있어요.",
                    en: "In Hub, open Plugins, then the MCP servers tab, and press Add server. Enter one server entry and a name, or paste a whole mcpServers block from another app.")),
                .init(clip: mcpAdded, caption: (
                    ko: "추가한 서버는 연결 상태와 도구 수와 함께 목록에 나타나요. 사용 범위를 메인 Picky만으로 바꾸면 Pickle에서는 이 서버를 쓰지 않아요. 변경은 실행 중인 세션에 자동으로 적용돼요.",
                    en: "The new server appears with its connection state and tool count. Set Available to → Main Picky only and Pickles won't use it. Changes apply to live sessions automatically.")),
            ]
        ),
        GuideDefinition(
            id: "phone-access",
            level: .advanced,
            title: (ko: "폰에서 이어가기", en: "Continue on your phone"),
            summary: (ko: "웹 접속을 켜고 폰을 연결해, 자리를 비운 사이에도 Pickle을 확인해요.",
                      en: "Turn on web access and pair your phone to check on Pickles while you're away."),
            steps: [
                .init(clip: phoneSetup, caption: (
                    ko: "Hub의 웹 접속에서 웹 접속 사용을 켜고, 원격 접속에서 폰이 Mac에 닿는 방법을 골라요. Tailscale Serve나 Cloudflare Tunnel처럼 직접 마련한 경로만 쓸 수 있어요.",
                    en: "In Hub, open Web access, turn on Use web access, and choose how your phone reaches this Mac under Remote access. Only a path you set up yourself works: Tailscale Serve or Cloudflare Tunnel.")),
                .init(clip: phonePair, caption: (
                    ko: "기기 연결을 누르면 QR 코드와 연결 코드가 나와요. 폰 브라우저에서 주소를 열어 홈 화면에 추가하고, 그 앱에서 QR 코드를 스캔하거나 코드를 입력해요. 연결한 기기는 목록에 보여요.",
                    en: "Press Connect a device to get a QR code and a pairing code. On the phone, open the address, add it to the Home Screen, then scan the QR code or type the code in that app. Paired devices are listed below.")),
                .init(clip: phoneUse, caption: (
                    ko: "폰에서는 목록에서 Pickle을 열어요. Mac의 대화 카드와 비슷하게 보이고, 입력을 기다리는 질문에는 버튼으로 바로 답할 수 있어요.",
                    en: "On the phone, open a Pickle from the list. It looks like the card on your Mac, and you can answer a question it is waiting on with a tap.")),
            ]
        ),
        GuideDefinition(
            id: "pi-handoff",
            level: .advanced,
            title: (ko: "Pi에서 Picky로 넘기기", en: "Hand a Pi session to Picky"),
            summary: (ko: "Pi 터미널에서 하던 일을 새 Pickle로 넘겨 이어가요.",
                      en: "Hand the work from a Pi terminal to a new Pickle and keep going."),
            steps: [
                .init(clip: handoffType, caption: (
                    ko: "Pi 터미널에서 작업하다가 `/handoff-to-picky 이어서 할 지시`를 입력해요. Pi가 작업 중일 때 지시를 생략하면 `continue`가 전달돼요. Hub의 플러그인에서 'Pi 대화 가져오기 명령'을 설치하고, Pi에서 `/reload`를 한 번 실행해 두어야 해요.",
                    en: "While working in a Pi terminal, type `/handoff-to-picky` followed by what to do next. If Pi is busy and you give no instruction, `continue` is sent. Install \"Pi conversation handoff\" from Hub → Plugins first and run `/reload` in Pi once.")),
                .init(clip: handoffDock, caption: (
                    ko: "Pi가 작업 중이면 그 턴을 멈추고, Picky가 새 Pickle을 만들어 Dock에 추가해요. Pi에는 새 Pickle의 제목이 알림으로 나와요. Pi가 쉬는 중이면 새 작업을 시작하지 않고 완료된 Pickle 카드로 Dock에 고정해요.",
                    en: "If Pi is mid-turn, it stops that turn and Picky creates a new Pickle in the Dock. Pi prints the new Pickle's title. If Pi is idle, nothing new runs: Picky pins a completed Pickle card in the Dock instead.")),
                .init(clip: handoffCard, caption: (
                    ko: "Dock에서 새 Pickle을 열면 방금 입력한 지시가 첫 메시지로 들어 있고 작업이 바로 이어져요. Pi 세션 파일과 작업 폴더, 최근 대화가 맥락으로 함께 넘어가요.",
                    en: "Open the new Pickle from the Dock: your instruction is its first message and the work continues right away. The Pi session file, working folder, and recent messages come along as context.")),
            ]
        ),
    ] }

    // MARK: Layers

    static let editorSize = CGSize(width: 720, height: 300)
    static let terminalSize = CGSize(width: 580, height: 330)
    static let terminalOrigin = CGPoint(x: 690, y: 190)
    static let resumeTerminalSize = CGSize(width: 680, height: 400)
    static let resumeTerminalOrigin = CGPoint(x: 260, y: 170)
    static var handoffTypedStops: [String] { AdvLayers.typedStops(AdvCopy.handoffCommand, step: 3) }
    static var resumeTypedStops: [String] { AdvLayers.typedStops(AdvCopy.terminalFollowUp, step: 2) }

    static func renderLayers(hub: StageHubFixture) throws {
        let F = StageFixtures.self

        // teach-rules
        try AdvLayers.renderVoice("adv-rule-voice", AdvCopy.ruleSpoken)
        try AdvLayers.renderReply("adv-rule-reply", AdvCopy.ruleReply)
        let editorLines: [AdvEditorLine] = [
            .init(text: "## Persona", kind: .heading), .init(text: "…", kind: .gap),
            .init(text: "## Work routing", kind: .heading), .init(text: "…", kind: .gap),
            .init(text: "## Self-update", kind: .heading), .init(text: "…", kind: .gap),
            .init(text: ""),
            .init(text: "## Pickle execution", kind: .added),
            .init(text: AdvCopy.ruleLine, kind: .added),
        ]
        try StageLayers.renderFixture("adv-rule-editor", size: AdvEditorWindow.layerSize(editorSize)) {
            AdvEditorWindow(title: "AGENTS.md", lines: editorLines, size: editorSize)
        }

        // terminal-resume
        let artifact = PickyArtifact(id: "pr", kind: "report", title: tr("PR 설명 초안", "PR description draft"),
                                     path: "/tmp/pr.md", url: nil, updatedAt: StageClock.ago(20))
        let before = Array(F.loginDoneMessages.prefix(3))
        let followUp = F.message("u-pr", .userText, ago: 40, AdvCopy.terminalFollowUp)
        let prReply = F.message("a-pr", .agentText, ago: 25, AdvCopy.terminalReply)
        let loginTitle = tr("로그인 테스트 수정", "Fix login tests")
        try AdvLayers.renderCard("adv-card-resume-0", AdvLayers.session(
            id: "login", title: loginTitle, summary: tr("테스트 18개 통과", "18 tests passing"),
            status: .completed, running: false, messages: before, artifacts: [artifact]))
        try AdvLayers.renderCard("adv-card-resume-1", AdvLayers.session(
            id: "login", title: loginTitle, summary: tr("PR #482 올림", "Opened PR #482"),
            status: .completed, running: false, messages: before + [followUp, prReply], artifacts: [artifact],
            sync: PickyTerminalSessionSyncOutcome(sessionId: "login", baselineFound: true, importedMessageCount: 2,
                                                  activeLastMessageId: "a-pr", baselinePiMessageId: "a3")))
        for (name, highlight) in [("adv-menu", nil), ("adv-menu-copy", "copy"), ("adv-menu-sync", "sync")] as [(String, String?)] {
            try StageLayers.renderFixture(name, size: CGSize(width: 250 + AdvMacMenu.margin * 2, height: 392)) {
                AdvMacMenu.conversationMenu(highlight: highlight)
            }
        }
        let shop = "/Users/you/shop"
        let history: [AdvTermLine] = [
            .init(text: "pi · \(shop)", style: .dim), .init(text: "", style: .dim),
            .init(text: "> " + F.loginDoneMessages[0].text!, style: .user),
            .init(text: tr("다 고쳤어요. 로그인 테스트 18개가 모두 통과했고, CI도 초록불이에요.",
                           "All fixed. All 18 login tests pass and CI is green."), style: .agent),
            .init(text: "", style: .dim),
        ]
        let rs = resumeTerminalSize
        try AdvLayers.renderTerminal("adv-term-empty", title: "zsh", lines: [.init(text: "% ", style: .command)], size: rs, caret: true)
        try AdvLayers.renderTerminal("adv-term-paste", title: "zsh", lines: [.init(text: "% " + AdvCopy.resumeCommand, style: .command)], size: rs)
        for (i, typed) in resumeTypedStops.enumerated() {
            try AdvLayers.renderTerminal("adv-term-type-\(i)", title: "pi", lines: history + [.init(text: "> " + typed, style: .user)], size: rs, caret: true)
        }
        try AdvLayers.renderTerminal("adv-term-hist", title: "pi", lines: history + [.init(text: "> ", style: .user)], size: rs, caret: true)
        try AdvLayers.renderTerminal("adv-term-reply", title: "pi", lines: history + [
            .init(text: "> " + AdvCopy.terminalFollowUp, style: .user), .init(text: AdvCopy.terminalReply, style: .agent),
            .init(text: "", style: .dim), .init(text: "> ", style: .user)], size: rs, caret: true)

        // scheduled-jobs
        try AdvLayers.renderQuickInput("adv-sched-quick", AdvCopy.scheduleAsk)
        try AdvLayers.renderReply("adv-sched-reply", AdvCopy.scheduleReply)
        try AdvHub.renderCalendar(hub: hub)

        // mcp-servers
        try AdvHub.renderMcp(hub: hub)

        // phone-access
        try AdvHub.renderRemote(hub: hub)

        // pi-handoff
        let ts = terminalSize
        let piBase: [AdvTermLine] = [
            .init(text: "pi · \(shop)", style: .dim), .init(text: "", style: .dim),
            .init(text: "> " + tr("로그인 테스트 깨진 거 고쳐줘", "Fix the broken login tests"), style: .user),
            .init(text: tr("세션 쿠키 이름이 바뀐 게 원인 같아요. 픽스처를 고치고 테스트를 다시 돌리는 중…",
                           "The session cookie rename looks like the cause. Fixing the fixtures and rerunning the tests…"), style: .agent),
            .init(text: "", style: .dim),
        ]
        for (i, typed) in handoffTypedStops.enumerated() {
            try AdvLayers.renderTerminal("adv-hand-type-\(i)", title: "pi", lines: piBase + [.init(text: "> " + typed, style: .user)], size: ts, caret: true)
        }
        try AdvLayers.renderTerminal("adv-hand-base", title: "pi", lines: piBase + [.init(text: "> ", style: .user)], size: ts, caret: true)
        try AdvLayers.renderTerminal("adv-hand-done", title: "pi", lines: piBase + [
            .init(text: "> " + AdvCopy.handoffCommand, style: .user),
            .init(text: "Picky Pickle started: " + AdvCopy.handoffInstruction, style: .notice),
            .init(text: "", style: .dim), .init(text: "> ", style: .user)], size: ts, caret: true)
        try AdvLayers.renderHandoffDock()
        let kickoff = F.message("h1", .userText, ago: 20, AdvCopy.handoffInstruction)
        let activity = F.message("hact", .agentActivity, ago: 12, nil, activity: PickyActivitySummary(bash: 2, read: 4))
        let hello = F.message("h2", .agentText, ago: 6,
            tr("Pi 세션에서 하던 로그인 테스트 수정을 이어받았어요. 마지막 테스트 결과부터 확인할게요.",
               "I picked up the login test fix from the Pi session. I'll check the last test run first."))
        try AdvLayers.renderCard("adv-card-handoff", AdvLayers.session(
            id: "handoff", title: AdvCopy.handoffInstruction, summary: AdvLayers.handoffSpec.summary,
            status: .running, running: true, messages: [kickoff, activity, hello]))
    }

    // MARK: Shared geometry

    static let hubOrigin = CGPoint(x: 290, y: 90)
    static var cardOrigin: CGPoint { DesktopState.cardOrigin }
    /// The ⋯ button in the card header, in desktop points.
    static var ellipsis: CGPoint { CGPoint(x: cardOrigin.x + StageLayerSet.cardWidth - 50, y: cardOrigin.y + 23) }
    static var cardCamera: Camera { Camera(zoom: 1.6, focus: CGPoint(x: cardOrigin.x + 250, y: 300)) }

    static func keyframePoint(_ t: Double, _ keys: [(Double, CGPoint)]) -> CGPoint {
        guard var previous = keys.first else { return .zero }
        if t <= previous.0 { return previous.1 }
        for key in keys.dropFirst() {
            if t <= key.0 {
                let span = max(0.0001, key.0 - previous.0)
                return lerp(previous.1, key.1, easeInOut(clamp01((t - previous.0) / span)))
            }
            previous = key
        }
        return previous.1
    }

    static func ripple(_ t: Double, at start: Double, _ point: CGPoint) -> (CGPoint, Double)? {
        t >= start && t < start + 0.45 ? (point, prog(t, start, 0.45)) : nil
    }

    // MARK: teach-rules

    static let pRule = CGPoint(x: 760, y: 440)

    static let ruleSpeak = GuideClip(duration: 7.2) { t in
        var s = DesktopState()
        s.cursor = pRule
        s.mascotTime = t
        s.mascot = t < 0.7 ? .idle : (t < 4.6 ? .listening : .processing)
        s.captureBorder = window(t, 0.7, 5.4, fade: 0.25)
        if t >= 0.9 {
            s.voice = prefixLayer("adv-rule-voice", AdvCopy.ruleSpoken, words: false, prog(t, 0.9, 2.8))
            s.voiceOpacity = 1 - prog(t, 6.7, 0.3)
        }
        if t >= 4.9 { s.chips = "chips-thinking"; s.chipsOpacity = prog(t, 4.9, 0.2) }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.7, focus: CGPoint(x: 830, y: 470)),
                          keys: pushToTalkKeys(t, show: 0.2, press: 0.7, release: 4.6, hide: 5.4))
    }

    static let ruleReply = GuideClip(duration: 6.0) { t in
        var s = DesktopState()
        s.cursor = pRule
        s.mascotTime = t
        s.mascot = .responding
        s.reply = prefixLayer("adv-rule-reply", AdvCopy.ruleReply, words: true, prog(t, 0.3, 2.2))
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.7, focus: CGPoint(x: 850, y: 470)))
    }

    static let ruleFile = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        s.windows = [StageOverlay(name: "adv-rule-editor", origin: CGPoint(x: 400, y: 190))]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.4, focus: CGPoint(x: 800, y: 340)))
    }

    // MARK: terminal-resume

    /// Row centers inside the staged menu, in desktop points.
    static var menuOrigin: CGPoint { CGPoint(x: ellipsis.x - 250 + 20 - AdvMacMenu.margin, y: ellipsis.y + 12 - AdvMacMenu.margin) }
    static var copyRow: CGPoint { CGPoint(x: menuOrigin.x + AdvMacMenu.margin + 90, y: menuOrigin.y + AdvMacMenu.margin + 42) }
    static var syncRow: CGPoint { CGPoint(x: menuOrigin.x + AdvMacMenu.margin + 90, y: menuOrigin.y + AdvMacMenu.margin + 68) }

    /// Pointer opens the card menu, picks `row`, and the menu closes. With `after`, the card then updates.
    static func menuClip(duration: Double, pick row: CGPoint, highlight: String, before: String, after: String?) -> GuideClip {
        GuideClip(duration: duration) { t in
            var s = DesktopState()
            s.showBrowser = false
            s.mascot = nil
            s.dock = "dock-done"
            s.card = before
            s.cursor = keyframePoint(t, [(0, CGPoint(x: ellipsis.x - 220, y: ellipsis.y + 190)), (1.0, ellipsis),
                                         (1.9, ellipsis), (2.6, row)])
            let openAt = 1.15, pickAt = 3.3
            if t >= openAt && t < pickAt + 0.1 {
                let shown = min(prog(t, openAt, 0.12), 1 - prog(t, pickAt, 0.1))
                let name = t >= 2.6 ? "adv-menu-\(highlight)" : "adv-menu"
                s.aboveHUD = [StageOverlay(name: name, origin: menuOrigin, opacity: shown)]
            }
            s.clickRipple = ripple(t, at: 1.05, ellipsis) ?? ripple(t, at: pickAt, row)
            if let after, t >= 3.9 {
                s.cardPrevious = before
                s.card = after
                s.cardMix = easeOut(prog(t, 3.9, 0.5))
            }
            s.cursor = t > pickAt + 0.6 ? lerp(row, CGPoint(x: row.x - 80, y: row.y + 130), easeInOut(prog(t, pickAt + 0.6, 0.8))) : s.cursor
            return GuideFrame(desktop: s, camera: cardCamera)
        }
    }

    static var resumeCopy: GuideClip {
        menuClip(duration: 5.6, pick: copyRow, highlight: "copy", before: "adv-card-resume-0", after: nil)
    }

    static var resumeSync: GuideClip {
        menuClip(duration: 6.6, pick: syncRow, highlight: "sync", before: "adv-card-resume-0", after: "adv-card-resume-1")
    }

    static let resumeTerminal = GuideClip(duration: 8.6) { t in
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        let typedStart = 3.6, typedEnd = 5.8
        let layer: String
        if t < 0.5 { layer = "adv-term-empty" }
        else if t < 2.0 { layer = "adv-term-paste" }
        else if t < typedStart { layer = "adv-term-hist" }
        else if t < 6.2 {
            let stops = resumeTypedStops
            layer = t < typedStart + 0.15 ? "adv-term-hist" : "adv-term-type-\(min(stops.count - 1, Int(prog(t, typedStart, typedEnd - typedStart) * Double(stops.count))))"
        } else { layer = "adv-term-reply" }
        let origin = CGPoint(x: resumeTerminalOrigin.x - AdvTerminalWindow.margin, y: resumeTerminalOrigin.y - AdvTerminalWindow.margin)
        s.windows = [StageOverlay(name: layer, origin: origin)]
        var keys: GuideKeycaps.Spec?
        if t >= 0.2 && t < 1.5 {
            keys = shortcutKeys([("⌘", "command"), ("V", "v")], t, show: 0.2, press: 0.55, release: 1.0, hide: 1.5)
        } else if t >= 2.0 && t < 3.0 {
            keys = shortcutKeys([("↩", "return")], t, show: 2.0, press: 2.3, release: 2.5, hide: 3.0)
        } else if t >= 5.6 && t < 6.6 {
            keys = shortcutKeys([("↩", "return")], t, show: 5.6, press: 5.95, release: 6.15, hide: 6.6)
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.75, focus: CGPoint(x: resumeTerminalOrigin.x + 340, y: resumeTerminalOrigin.y + 170)), keys: keys)
    }

    // MARK: scheduled-jobs

    static let scheduleAsk = GuideClip(duration: 7.6) { t in
        var s = DesktopState()
        s.cursor = CGPoint(x: 560, y: 430)
        s.mascotTime = t
        s.mascot = t < 4.2 ? .idle : (t < 5.2 ? .processing : .responding)
        if t >= 0.95 && t < 4.5 {
            s.quickInput = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.2, 0.25))
            let typed = prog(t, 1.4, 2.0)
            s.quickInputLayer = typed <= 0 ? "adv-sched-quick-0" : prefixLayer("adv-sched-quick", AdvCopy.scheduleAsk, words: false, typed)
            s.captureBorder = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.6, 0.3))
        }
        if t >= 4.3 && t < 5.4 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 4.3, 5.4, fade: 0.2) }
        if t >= 5.2 { s.reply = prefixLayer("adv-sched-reply", AdvCopy.scheduleReply, words: true, prog(t, 5.2, 1.2)) }
        var keys: GuideKeycaps.Spec?
        if t >= 0.1 && t < 1.4 {
            let tapped = (t >= 0.45 && t < 0.6) || (t >= 0.75 && t < 0.9)
            keys = .init(keys: [("⌃", "control")], pressed: tapped, status: tr("두 번", "twice"), opacity: window(t, 0.1, 1.4, fade: 0.2))
        } else if t >= 3.7 && t < 4.7 {
            keys = .init(keys: [("↩", "return")], pressed: t >= 4.0 && t < 4.2, status: nil, opacity: window(t, 3.7, 4.7, fade: 0.2))
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: 700, y: 470)), keys: keys)
    }

    static var calendarCamera: Camera { Camera(zoom: 1.3, focus: CGPoint(x: 800, y: 440)) }

    static let scheduleCalendar = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        s.windows = [StageOverlay(name: "adv-hub-calendar", origin: hubOrigin)]
        return GuideFrame(desktop: s, camera: calendarCamera)
    }

    /// The first projected run of the new job, where the pointer clicks.
    static let calendarMark = CGPoint(x: hubOrigin.x + 643, y: hubOrigin.y + 401)

    static let scheduleDetail = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.cursor = calendarMark
        s.windows = [StageOverlay(name: "adv-hub-calendar", origin: hubOrigin)]
        s.aboveHUD = [StageOverlay(name: "adv-hub-calendar-detail",
                                   origin: CGPoint(x: calendarMark.x - 280 - AdvPopover.margin, y: calendarMark.y + 18 - AdvPopover.margin))]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.45, focus: CGPoint(x: 880, y: 545)))
    }

    // MARK: mcp-servers

    static var mcpCamera: Camera { Camera(zoom: 1.3, focus: CGPoint(x: 800, y: 440)) }

    static let mcpList = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.cursor = CGPoint(x: hubOrigin.x + 285, y: hubOrigin.y + 235)
        s.windows = [StageOverlay(name: "adv-hub-mcp-1", origin: hubOrigin)]
        return GuideFrame(desktop: s, camera: mcpCamera)
    }

    static let mcpAdded = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.cursor = CGPoint(x: hubOrigin.x + 410, y: hubOrigin.y + 530)
        s.windows = [StageOverlay(name: "adv-hub-mcp-2", origin: hubOrigin)]
        return GuideFrame(desktop: s, camera: mcpCamera)
    }

    // MARK: phone-access

    static let phoneSetup = GuideClip.still {
        GuideFrame(replacement: AnyView(AdvCrop(layer: "adv-hub-remote", rect: CGRect(x: 0, y: 0, width: 1020, height: 637.5))))
    }

    static let phonePair = GuideClip.still {
        GuideFrame(replacement: AnyView(AdvCrop(layer: "adv-hub-remote", rect: CGRect(x: 0, y: 500, width: 1020, height: 637.5))))
    }

    static let phoneUse = GuideClip(duration: 7.0) { t in
        let list = "pwa-rooms-dark", room = "pwa-room-deploy-dark"
        let mix = easeInOut(prog(t, 1.7, 0.5))
        var taps: [AdvPhoneScene.Tap] = []
        // CSS pixel positions inside the 390x844 web app.
        if t >= 1.4 && t < 1.9 { taps.append(.init(point: CGPoint(x: 190, y: 462), progress: prog(t, 1.4, 0.5))) }
        if t >= 4.6 && t < 5.1 { taps.append(.init(point: CGPoint(x: 201, y: 259), progress: prog(t, 4.6, 0.5))) }
        let scene = AdvPhoneScene(screen: t < 1.7 ? list : room, previous: t >= 1.7 && mix < 1 ? list : nil, mix: mix, taps: taps)
        return GuideFrame(replacement: AnyView(scene))
    }

    // MARK: pi-handoff

    static var handoffCamera: Camera { Camera(zoom: 1.5, focus: CGPoint(x: 1120, y: 330)) }
    static var handoffTerminalLayerOrigin: CGPoint {
        CGPoint(x: terminalOrigin.x - AdvTerminalWindow.margin, y: terminalOrigin.y - AdvTerminalWindow.margin)
    }

    static let handoffType = GuideClip(duration: 7.0) { t in
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        let stops = handoffTypedStops
        let layer: String
        if t < 0.9 { layer = "adv-hand-base" }
        else if t < 4.3 { layer = "adv-hand-type-\(min(stops.count - 1, Int(prog(t, 0.9, 2.8) * Double(stops.count))))" }
        else { layer = "adv-hand-done" }
        s.windows = [StageOverlay(name: layer, origin: handoffTerminalLayerOrigin)]
        let keys = shortcutKeys([("↩", "return")], t, show: 3.6, press: 4.0, release: 4.25, hide: 4.9)
        return GuideFrame(desktop: s, camera: handoffCamera, keys: keys)
    }

    static let handoffDock = GuideClip(duration: 6.0) { t in
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        s.windows = [StageOverlay(name: "adv-hand-done", origin: handoffTerminalLayerOrigin)]
        s.dock = t < 1.2 ? "dock-pre" : "adv-dock-handoff"
        if t >= 1.2 { s.dockPrevious = "dock-pre"; s.dockMix = easeOut(prog(t, 1.2, 0.4)) }
        return GuideFrame(desktop: s, camera: handoffCamera)
    }

    static let handoffCard = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.cursor = CGPoint(x: 1010, y: 700)
        s.dock = "adv-dock-handoff-open"
        s.card = "adv-card-handoff"
        return GuideFrame(desktop: s, camera: cardCamera)
    }
}

// MARK: - Frame helpers

/// A crop of a rendered layer (layer points) scaled to fill the 960x600 frame.
struct AdvCrop: View {
    let layer: String
    let rect: CGRect

    var body: some View {
        let image = StageLayers.load(layer)
        let scale = GuideFrameView.size.width / rect.width
        Image(nsImage: image).resizable().interpolation(.high)
            .frame(width: image.size.width * scale, height: image.size.height * scale)
            .offset(x: -rect.minX * scale, y: -rect.minY * scale)
            .frame(width: GuideFrameView.size.width, height: GuideFrameView.size.height, alignment: .topLeading)
            .clipped()
    }
}

/// A phone bezel on a dark backdrop with optional touch ripples (PWA captures are staged chrome).
struct AdvPhoneScene: View {
    struct Tap { let point: CGPoint; let progress: Double }

    let screen: String
    var previous: String? = nil
    var mix: Double = 1
    var taps: [Tap] = []
    static let phoneHeight: CGFloat = 700
    static let phoneTop: CGFloat = 28

    var body: some View {
        let height = Self.phoneHeight
        let unit = height / 844
        let width = height * 390 / 844
        let origin = CGPoint(x: GuideFrameView.size.width / 2 - width / 2, y: Self.phoneTop)
        ZStack(alignment: .topLeading) {
            LinearGradient(colors: [StagePalette.navy2, StagePalette.navy], startPoint: .topLeading, endPoint: .bottomTrailing)
            PhoneFrame(screen: screen, previous: previous, mix: mix, height: height)
                .frame(width: GuideFrameView.size.width, height: GuideFrameView.size.height)
                .offset(y: Self.phoneTop + height / 2 - GuideFrameView.size.height / 2)
            ForEach(Array(taps.enumerated()), id: \.offset) { _, tap in
                let p = CGPoint(x: origin.x + tap.point.x * unit, y: origin.y + (50 + tap.point.y) * unit)
                Circle().fill(Color.white.opacity(0.35 * (1 - tap.progress)))
                    .overlay(Circle().stroke(Color.white.opacity(0.85 * (1 - tap.progress)), lineWidth: 2))
                    .frame(width: 22 + 30 * tap.progress, height: 22 + 30 * tap.progress)
                    .position(p)
            }
        }
        .frame(width: GuideFrameView.size.width, height: GuideFrameView.size.height)
    }
}
