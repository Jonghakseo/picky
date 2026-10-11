// 초급 (beginner) guides.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum BeginnerGuides {
    static var all: [GuideDefinition] { [
        GuideDefinition(
            id: "follow-up-steer",
            level: .beginner,
            title: (ko: "후속 요청과 끼어들기", en: "Follow up or steer a running Pickle"),
            summary: (ko: "Pickle이 일하는 중에는 Return으로 지시를 바꾸고, Option + Return으로 응답이 끝난 뒤에 이어서 시켜요.",
                      en: "While a Pickle is working, Return steers it now and Option + Return queues a follow-up for after its reply."),
            steps: [
                .init(clip: steerClip, caption: (
                    ko: "Pickle이 일하는 동안 Return을 누르면 진행 중인 작업에 바로 지시를 보내요. 보낸 말풍선은 Pickle이 받을 때까지 흐리게 보이고, 전송을 취소할 수 있어요. 화면이 함께 가지 않은 메시지는 수정도 할 수 있어요.",
                    en: "While a Pickle is working, Return sends guidance into the current task right away. Your message stays dimmed until the Pickle takes it, and you can cancel the send, or edit it when no screen is attached.")),
                .init(clip: followClip, caption: (
                    ko: "Option + Return은 응답이 끝난 뒤에 보내는 후속 요청이에요. 입력창 위 예약 메시지 줄에 쌓이고, 펼치면 지금 보내기·수정·삭제를 고를 수 있어요.",
                    en: "Option + Return sends a follow-up after the current reply. It waits in the scheduled bar above the composer; open the bar to Send now, Edit, or Delete.")),
                .init(clip: afterDoneClip, caption: (
                    ko: "Pickle이 일을 끝낸 뒤에는 Return만 눌러도 후속 요청이 돼요. 같은 Pickle에서 대화를 이어가요.",
                    en: "Once a Pickle has finished, plain Return sends a follow-up in the same Pickle.")),
            ]
        ),
        GuideDefinition(
            id: "answer-question",
            level: .beginner,
            title: (ko: "Pickle 질문에 답하기", en: "Answer a Pickle's question"),
            summary: (ko: "Pickle이 물어보면 Dock에 점이 붙어요. 카드 안 질문에서 바로 골라 답해요.",
                      en: "When a Pickle asks something, a dot appears at the end of its Dock row. Answer right in its card."),
            steps: [
                .init(clip: questionOpenClip, caption: (
                    ko: "Pickle이 입력을 기다리면 Dock 줄 끝에 점이 붙어요. 아직 안 읽었으면 파란 점이고, 읽은 뒤에는 상태 색 점이 남아요. Pickle을 누르면 카드가 열려요.",
                    en: "When a Pickle is waiting for input, a dot appears at the end of its Dock row: blue while unread, then a status-colored dot once you've seen it. Click the Pickle to open its card.")),
                .init(clip: questionAnswerClip, caption: (
                    ko: "카드의 질문 말풍선에서 옵션을 누르면 답이 Pickle에게 가요. 답한 말풍선은 '답변 완료'로 접혀요. 답하고 싶지 않으면 건너뛰기를 눌러요.",
                    en: "Click an option in the question bubble and your answer goes to the Pickle. The bubble collapses to “Answered”. To pass, click Skip.")),
            ]
        ),
        GuideDefinition(
            id: "dock-organize",
            level: .beginner,
            title: (ko: "Dock 정리하기", en: "Organize your Dock"),
            summary: (ko: "Pickle을 그룹으로 묶고, 필요 없는 Pickle은 꾹 눌러 보관해요. 실수하면 바로 되돌릴 수 있어요.",
                      en: "Group related Pickles, and press and hold one to archive it. Undo is one click away."),
            steps: [
                .init(clip: createGroupClip, caption: (
                    ko: "Dock 아래쪽 + 슬롯을 눌러 새 그룹…을 고르면, 그룹 이름을 적고 함께 둘 Pickle을 고를 수 있어요.",
                    en: "Click the + slot at the bottom of the Dock and choose New Group… to name a group and pick which Pickles go in.")),
                .init(clip: dragIntoGroupClip, caption: (
                    ko: "Pickle을 그룹으로 끌어다 놓으면 손을 떼는 순간 그룹으로 옮겨져요. 비어 있는 그룹에는 'Pickle을 끌어다 놓으세요'가 보여요.",
                    en: "Drag a Pickle onto a group and it moves in when you release. An empty group shows “Drop a Pickle here”.")),
                .init(clip: archiveClip, caption: (
                    ko: "Dock에서 Pickle을 1.2초쯤 꾹 누르고 있으면 보관돼요. 화면 오른쪽 아래에 알림이 뜨고, 6초 안에 되돌리기를 누르면 Dock으로 돌아와요.",
                    en: "Press and hold a Pickle in the Dock for about 1.2 seconds to archive it. A toast appears at the bottom right; click Undo within 6 seconds to bring it back.")),
            ]
        ),
        GuideDefinition(
            id: "shortcuts",
            level: .beginner,
            title: (ko: "단축키로 빠르게 이동", en: "Move fast with shortcuts"),
            summary: (ko: "Command를 길게 누르면 Dock에 번호가 떠요. 번호로 Pickle을 열고, 안 읽은 Pickle은 단축키 하나로 열어요.",
                      en: "Hold Command to see numbers in the Dock. Open a Pickle by number, or jump to an unread one with a single shortcut."),
            steps: [
                .init(clip: hintClip, caption: (
                    ko: "Dock이나 Pickle 카드가 활성일 때 Command를 1초쯤 누르고 있으면 Dock 행마다 번호가 떠요. 번호는 위에서부터 9개까지, 펼친 그룹 안 Pickle도 세요.",
                    en: "With the Dock or a Pickle card active, hold Command for about a second and each Dock row shows a number. Numbers cover the first 9 rows from the top, including Pickles inside expanded groups.")),
                .init(clip: numberClip, caption: (
                    ko: "Command + 숫자를 누르면 그 번호 행의 Pickle 카드가 열리거나 닫혀요.",
                    en: "Press Command + a number to open or close the Pickle in that row.")),
                .init(clip: focusClip, caption: (
                    ko: "Pickle 열기 단축키(기본값 왼쪽 Command + 오른쪽 Command)는 커서가 있는 화면에서 Dock 맨 위쪽의 읽지 않은 Pickle을 열어요. 읽지 않은 Pickle이 없으면 마지막으로 연 Pickle을, 그것도 없으면 맨 위 Pickle을 열어요.",
                    en: "The Focus Pickle shortcut (Left Command + Right Command by default) opens the first unread Pickle in the Dock on the display your cursor is on. If none is unread, it opens the one you opened last, or the top one if there is none.")),
            ]
        ),
        GuideDefinition(
            id: "notify-done",
            level: .beginner,
            title: (ko: "끝나면 알림 받기", en: "Get notified when it's done"),
            summary: (ko: "Pickle마다 완료 알림을 켜 두면 일이 끝났을 때 macOS 알림으로 알려줘요.",
                      en: "Turn on completion alerts per Pickle and macOS tells you when the work is done."),
            steps: [
                .init(clip: notifyToggleClip, caption: (
                    ko: "카드 아래 설정 칩(모델·생각 수준)을 열면 '완료되면' 항목이 있어요. 'macOS 알림 보내기'를 켜면 이 Pickle이 끝날 때 알림이 와요. 'Main Picky에 보고'는 완료를 Main Picky에게 전해요. 기본은 둘 다 꺼져 있어요.",
                    en: "Open the settings chip (model and thinking level) under the card to find “When done”. Turn on “Send a macOS notification” and you get an alert when this Pickle finishes; “Report to Main Picky” tells Main Picky instead. Both are off by default.")),
                .init(clip: notifyDoneClip, caption: (
                    ko: "Pickle이 끝나면 Dock 아이콘이 완료 상태로 바뀌고 읽지 않은 파란 점이 붙어요. macOS 알림을 켜 둔 Pickle은 카드가 닫혀 있을 때 알림 배너도 떠요.",
                    en: "When a Pickle finishes, its Dock icon switches to the completed state with a blue unread dot. If macOS notifications are on for it, a banner also appears while its card is closed.")),
                .init(clip: notifyOpenClip, caption: (
                    ko: "알림을 누르면 Hub를 열지 않고 그 Pickle 카드가 바로 열려요.",
                    en: "Click the notification to open that Pickle's card right away, without opening Hub.")),
            ]
        ),
    ] }

    static func renderLayers(hub: StageHubFixture) throws {
        try BeginnerKeys.renderAll()
        try renderSteerLayers()
        try renderQuestionLayers()
        try renderOrganizeLayers()
        try renderShortcutLayers()
        try renderNotifyLayers()
    }

    typealias B = BeginnerFixtures
    typealias F = StageFixtures

    // MARK: Copy shown inside frames

    static var steerText: String { tr("린트도 같이 돌려줘", "Run lint too") }
    static var followText: String { tr("끝나면 CI도 확인해줘", "Check CI when you're done") }
    static var afterDoneText: String { tr("PR 올려줘", "Open the PR") }
    static var toneOptions: [String] { [tr("차분하게", "Calm"), tr("친근하게", "Friendly"), tr("단호하게", "Direct")] }

    static var runningMessages: [PickySessionMessage] { Array(F.loginMessages.prefix(5)) }
    static var doneMessages: [PickySessionMessage] { Array(F.loginDoneMessages.prefix(3)) }

    static func loginSpec(status: PickySessionStatus = .running, messages: [PickySessionMessage]? = nil,
                          steers: [PickyQueueItem] = [], followUps: [PickyQueueItem] = []) -> BeginnerFixtures.SessionSpec {
        .init(id: "login", title: tr("로그인 테스트 수정", "Fix login tests"), status: status,
              summary: tr("로그인 테스트 다시 실행 중", "Rerunning login tests"),
              messages: messages ?? runningMessages, queuedSteers: steers, queuedFollowUps: followUps,
              runningTool: status == .running)
    }

    // MARK: follow-up-steer

    static func renderSteerLayers() throws {
        // Return while running: steer.
        for index in 0...B.typedCount(steerText) {
            try B.renderCard("bg-steer-draft-\(index)", B.store(loginSpec()), draft: B.typedPrefix(steerText, index))
        }
        try B.renderCard("bg-steer-sent", B.store(loginSpec(steers: [B.queueItem(steerText, id: "q-steer")])))

        // Option + Return while running: follow-up after this reply.
        for index in 0...B.typedCount(followText) {
            try B.renderCard("bg-follow-draft-\(index)", B.store(loginSpec()), draft: B.typedPrefix(followText, index))
        }
        try B.renderCard("bg-follow-option", B.store(loginSpec()), draft: followText, option: true)
        try B.renderCard("bg-follow-sent", B.store(loginSpec(followUps: [B.queueItem(followText, id: "q-follow")])))

        // Return after it finished: follow-up.
        for index in 0...B.typedCount(afterDoneText) {
            try B.renderCard("bg-done-draft-\(index)", B.store(loginSpec(status: .completed, messages: doneMessages)),
                             draft: B.typedPrefix(afterDoneText, index))
        }
        let sent = doneMessages + [F.message("u3", .userText, ago: 2, afterDoneText)]
        try B.renderCard("bg-done-sent", B.store(loginSpec(status: .running, messages: sent)))
    }

    // MARK: answer-question

    static func copySpec(answered: String? = nil) -> BeginnerFixtures.SessionSpec {
        let request = PickyExtensionUiRequest(
            id: "q1", sessionId: "copy", method: "select",
            title: tr("어떤 톤으로 고칠까요?", "Which tone should I use?"),
            options: toneOptions, createdAt: StageClock.ago(20))
        var messages = [
            F.message("u1", .userText, ago: 200, tr("랜딩 페이지 카피 검토해줘", "Review the landing page copy")),
            F.message("act1", .agentActivity, ago: 120, nil, activity: PickyActivitySummary(read: 5)),
            F.message("a1", .agentText, ago: 60, tr("문장 12개를 읽어봤어요. 톤에 따라 고칠 방향이 달라져요.", "I read all 12 lines. How I fix them depends on the tone.")),
        ]
        let title = tr("랜딩 카피 리뷰", "Copy review")
        guard let answered else {
            messages.append(PickySessionMessage(id: "q1", kind: .agentQuestion, createdAt: StageClock.ago(20), originatedBy: nil, text: nil,
                                                question: request, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil))
            return .init(id: "copy", title: title, status: .waiting_for_input, summary: tr("톤 선택을 기다려요", "Waiting for a tone pick"),
                         messages: messages, pendingRequest: request)
        }
        messages.append(PickySessionMessage(id: "q1", kind: .agentQuestion, createdAt: StageClock.ago(20), originatedBy: nil, text: nil,
                                            question: request, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil,
                                            answerRows: [PickyQuestionAnswerRow(label: tr("톤", "Tone"), value: answered)]))
        messages.append(F.message("a2", .agentText, ago: 4, tr("좋아요. 그 톤으로 다듬을게요.", "Got it. I'll polish it in that tone.")))
        return .init(id: "copy", title: title, status: .running, summary: tr("카피 다듬는 중", "Polishing the copy"),
                     messages: messages, runningTool: false)
    }

    static func renderQuestionLayers() throws {
        let layout = PickyDockLayout(entries: [.session(id: "login"), .session(id: "webhook"), .session(id: "copy"),
                                               .session(id: "report"), .session(id: "qa"), .session(id: "deps")])
        try B.renderDock("bg-q-dock-wait", layout: layout, unread: ["copy"])
        try B.renderDock("bg-q-dock-wait-open", layout: layout, opened: "copy")
        try B.renderDock("bg-q-dock-run-open", layout: layout, opened: "copy", statuses: ["copy": .running])
        try B.renderCard("bg-q-card-ask", B.store(copySpec()))
        try B.renderCard("bg-q-card-answered", B.store(copySpec(answered: toneOptions[1])))
    }

    // MARK: dock-organize

    static func renderOrganizeLayers() throws {
        let name = B.groupName
        let empty = PickyDockLayout(entries: [.session(id: "login"), .session(id: "webhook"), .group(B.group(name, [])),
                                              .session(id: "copy"), .session(id: "report"), .session(id: "qa"), .session(id: "deps")])
        let grouped = PickyDockLayout(entries: [.session(id: "login"), .session(id: "webhook"), .group(B.group(name, ["copy"])),
                                                .session(id: "report"), .session(id: "qa"), .session(id: "deps")])
        let archived = PickyDockLayout(entries: [.session(id: "login"), .session(id: "webhook"), .group(B.group(name, ["copy"])),
                                                 .session(id: "qa"), .session(id: "deps")])
        let plain = PickyDockLayout(entries: ["login", "webhook", "copy", "report", "qa", "deps"].map { .session(id: $0) })
        try B.renderDock("bg-org-dock-plain", layout: plain)
        try B.renderDock("bg-org-dock-empty", layout: empty)
        try B.renderDock("bg-org-dock-grouped", layout: grouped)
        try B.renderDock("bg-org-dock-archived", layout: archived, skipping: ["report"])
        try StageLayers.render("bg-org-drag-copy", pad: 12) {
            PickyHUDDockSessionRow(
                session: F.dockSession(F.pickles.first { $0.id == "copy" }!), orientation: .vertical,
                isActive: false, isOpened: false, isScreenContextArmed: false, isScreenContextSticky: false,
                shortcutNumber: nil, isCommandShortcutHintVisible: false, shouldFlashCompletion: false,
                isUnread: false, metrics: .medium, isDragging: true)
            .frame(width: 156)
            .environment(\.pickyAppFontScale, 1)
        }
        try StageLayers.render("bg-org-picker") {
            BeginnerPopoverSurface {
                PickyRecentPickleFolderPickerView(
                    isPresented: .constant(true), pinnedPickleCwds: [],
                    recentPickleCwds: ["/Users/you/shop", "/Users/you/blog"],
                    onCreatePickleInRecentFolder: { _ in }, onChooseFolder: {}, onRemoveRecentPickleFolder: { _ in },
                    onPinPickleFolder: { _ in }, onUnpinPickleFolder: { _ in }, onReorderPinnedPickleFolders: { _ in },
                    availableSessionsForGroupCreation: B.dockSessions(), suggestedGroupColor: .blue, onCreateGroup: { _, _ in })
            }
        }
        try StageLayers.render("bg-org-creator") {
            BeginnerPopoverSurface {
                PickyDockGroupCreatorView(availableSessions: B.dockSessions(), suggestedColor: .blue,
                                          onCreate: { _, _ in }, onCancel: {})
            }
        }
        try StageLayers.render("bg-org-toast") {
            PickyHUDArchiveUndoToastPanelRoot(
                toast: PickyHUDArchiveUndoToast(sessionID: "report", title: tr("주간 지표 리포트", "Weekly report")), onUndo: {})
        }
    }

    // MARK: shortcuts

    static var baseLayout: PickyDockLayout {
        PickyDockLayout(entries: [.session(id: "login"), .session(id: "webhook"),
                                  .group(B.group(B.groupName, ["copy", "report", "qa"])), .session(id: "deps")])
    }

    static func webhookSpec() -> BeginnerFixtures.SessionSpec {
        .init(id: "webhook", title: tr("웹훅 재시도 조사", "Webhook retries"), status: .running, summary: tr("로그 분석 중", "Reading logs"),
              messages: [
                F.message("u1", .userText, ago: 240, tr("웹훅이 가끔 두 번 재시도돼. 원인 찾아줘", "The webhook sometimes retries twice. Find out why")),
                F.message("act1", .agentActivity, ago: 150, nil, activity: PickyActivitySummary(bash: 4, read: 9)),
                F.message("a1", .agentText, ago: 90, tr("로그를 읽고 있어요. 재시도 간격이 30초로 고정돼 있는 게 먼저 눈에 띄어요.", "I'm reading the logs. The retry interval is fixed at 30 seconds, which stands out first.")),
              ], runningTool: true)
    }

    static func reportSpec() -> BeginnerFixtures.SessionSpec {
        .init(id: "report", title: tr("주간 지표 리포트", "Weekly report"), status: .completed, summary: tr("리포트를 만들었어요", "Report is ready"),
              messages: [
                F.message("u1", .userText, ago: 400, tr("지난주 지표 리포트 만들어줘", "Make last week's metrics report")),
                F.message("act1", .agentActivity, ago: 120, nil, activity: PickyActivitySummary(bash: 5, read: 3)),
                F.message("a1", .agentText, ago: 30, tr("리포트를 만들었어요. 가입 전환율이 지난주보다 12% 올랐어요.", "The report is ready. Sign-up conversion rose 12% over last week.")),
              ])
    }

    static func renderShortcutLayers() throws {
        try B.renderDock("bg-sc-dock-login", layout: baseLayout, opened: "login")
        try B.renderDock("bg-sc-dock-login-hint", layout: baseLayout, opened: "login", commandHint: true)
        try B.renderDock("bg-sc-dock-webhook-hint", layout: baseLayout, opened: "webhook", commandHint: true)
        try B.renderDock("bg-sc-dock-unread", layout: baseLayout, unread: ["report", "deps"], statuses: ["report": .completed])
        try B.renderDock("bg-sc-dock-report", layout: baseLayout, opened: "report", unread: ["deps"])
        try B.renderCard("bg-sc-card-login", B.store(loginSpec(messages: Array(F.loginMessages.prefix(6)))))
        try B.renderCard("bg-sc-card-webhook", B.store(webhookSpec()))
        try B.renderCard("bg-sc-card-report", B.store(reportSpec()))
    }

    // MARK: notify-done

    static var notifyLayout: PickyDockLayout {
        PickyDockLayout(entries: [.session(id: "webhook"), .session(id: "copy"), .session(id: "login"),
                                  .group(B.group(B.groupName, ["report", "qa"])), .session(id: "deps")])
    }

    static func renderNotifyLayers() throws {
        let off = B.store(loginSpec())
        try B.renderCard("bg-nt-card", off)
        for (name, on) in [("bg-nt-menu-off", false), ("bg-nt-menu-on", true)] {
            let controls = PickyConversationRuntimeControlsView(
                presentation: PickyComposerRuntimePresentation(assistantRun: .init(model: "claude-opus-5-5", thinkingLevel: .medium)),
                actionError: nil, sessionID: "login", isModelPickerPresented: .constant(false), runtimeOptions: nil,
                modelPickerLoadState: .idle, isModelActionInFlight: false, isThinkingActionInFlight: false,
                isGlobalScopeActionInFlight: false, pickleRuntimeDefaults: ("", .automatic), scopeStaging: .init(),
                onOpenModelPicker: {}, onRetryRuntimeOptions: {}, onSelectModel: { _ in }, onSelectThinkingLevel: { _ in },
                onSetNewPickleDefaultModel: { _ in }, onSetNewPickleDefaultThinking: { _ in }, onBeginGlobalScopeEditing: {},
                onSetAllModelsEnabled: { _, _ in }, onSetStagedScopePattern: { _, _ in }, onReloadGlobalScope: {}, onApplyGlobalScope: {},
                completionNotifications: .init(notifyMain: false, notifyMacOS: on))
            try StageLayers.render(name) { BeginnerPopoverSurface { controls.settingsMenu } }
        }
        try B.renderDock("bg-nt-dock-run", layout: notifyLayout)
        try B.renderDock("bg-nt-dock-run-open", layout: notifyLayout, opened: "login")
        try B.renderDock("bg-nt-dock-done", layout: notifyLayout, unread: ["login"], statuses: ["login": .completed])
        try B.renderDock("bg-nt-dock-done-open", layout: notifyLayout, opened: "login", statuses: ["login": .completed])
        try StageLayers.renderFixture("bg-nt-banner", size: CGSize(width: BeginnerNotificationBanner.size.width + 40,
                                                                    height: BeginnerNotificationBanner.size.height + 40)) {
            BeginnerNotificationBanner(title: L10n.t("notif.session.completed.title"),
                                       body_: tr("로그인 테스트 18개가 모두 통과했어요.", "All 18 login tests pass."))
        }
    }
}
