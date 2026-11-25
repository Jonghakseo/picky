// 초급 (beginner) guides.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum BeginnerGuides {
    static var all: [GuideDefinition] { [
        GuideDefinition(
            id: "follow-up-steer",
            steps: [
                .init(clip: steerClip),
                .init(clip: followClip),
                .init(clip: afterDoneClip),
            ]
        ),
        GuideDefinition(
            id: "answer-question",
            steps: [
                .init(clip: questionOpenClip),
                .init(clip: questionAnswerClip),
            ]
        ),
        GuideDefinition(
            id: "dock-organize",
            steps: [
                .init(clip: createGroupClip),
                .init(clip: dragIntoGroupClip),
                .init(clip: archiveClip),
            ]
        ),
        GuideDefinition(
            id: "shortcuts",
            steps: [
                .init(clip: hintClip),
                .init(clip: numberClip),
                .init(clip: focusClip),
            ]
        ),
        GuideDefinition(
            id: "notify-done",
            steps: [
                .init(clip: notifyToggleClip),
                .init(clip: notifyDoneClip),
                .init(clip: notifyOpenClip),
            ]
        ),
        alarmGuide,
        inboxGuide,
        backgroundWorkGuide,
    ] }

    static func renderLayers(hub: StageHubFixture) throws {
        try BeginnerKeys.renderAll()
        try renderSteerLayers()
        try renderQuestionLayers()
        try renderOrganizeLayers()
        try renderShortcutLayers()
        try renderNotifyLayers()
        try renderAlarmLayers()
        try renderInboxLayers(hub: hub)
        try renderBackgroundWorkLayers()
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
        try renderScheduledOpenLayers()

        // Return after it finished: follow-up.
        for index in 0...B.typedCount(afterDoneText) {
            try B.renderCard("bg-done-draft-\(index)", B.store(loginSpec(status: .completed, messages: doneMessages)),
                             draft: B.typedPrefix(afterDoneText, index))
        }
        let sent = doneMessages + [F.message("u3", .userText, ago: 2, afterDoneText)]
        try B.renderCard("bg-done-sent", B.store(loginSpec(status: .running, messages: sent)))
    }

    /// The scheduled bar, opened: `PickyComposerScheduledSurface` draws the bar expanded and floats its panel above it. The
    /// open state lives in the composer's own model, which a render cannot reach (a click does not reach a window that is
    /// never ordered in), so the open bar is its production parts placed over the card's closed bar: the bar's frame was
    /// measured on `bg-follow-sent` (card-local x 12–434, bottom 524, 4 pt above the composer box).
    static let scheduledBarFrame = CGRect(x: 12, y: 496, width: 422, height: 28)
    static let scheduledPad: CGFloat = 24

    static var scheduledPresentation: PickyScheduledMessagesPresentation {
        PickyScheduledMessagesPresentation(followUps: [B.queueItem(followText, id: "q-follow")], scheduledMessages: [],
                                           now: PickyScheduledMessagesPresentation.currentMinute())
    }

    static func renderScheduledOpenLayers() throws {
        let presentation = scheduledPresentation
        try StageLayers.render("bg-follow-open", pad: scheduledPad) {
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                PickyScheduledMessagesPanelView(
                    presentation: presentation, maxHeight: 240, editingRowID: nil, pendingDeleteRowID: nil,
                    actionErrorRowID: nil, actionError: nil, onAction: { _, _ in }, onConfirmDelete: { _ in }, onCancelDelete: {})
                PickyScheduledMessagesBarView(presentation: presentation, isExpanded: true, onToggle: {})
            }
            .frame(width: scheduledBarFrame.width)
        }
        // The row's hover toolbar, a staged copy of the panel's private `rowToolbar`: Send now, Edit, Delete.
        try StageLayers.render("bg-follow-row-tools", pad: 4) { ScheduledRowToolbarCopy() }
    }

    /// Where the open bar's layer goes so its bar sits on the card's bar.
    static var scheduledOpenOrigin: CGPoint {
        let size = StageLayers.load("bg-follow-open").size
        return CGPoint(x: cardOrigin.x + scheduledBarFrame.minX - scheduledPad,
                       y: cardOrigin.y + scheduledBarFrame.maxY + scheduledPad - size.height)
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
                    availableSessionsForGroupCreation: B.dockSessions(), onCreateGroup: { _, _, _ in },
                    // The dock's New menu always carries the meeting entry (`PickyMeetingHUDController`), idle here.
                    // The folders are not git checkouts, so no row shows the worktree button.
                    meetingEntry: PickyNewMenuMeetingEntry(state: .idle))
            }
        }
        try StageLayers.render("bg-org-creator") {
            BeginnerPopoverSurface {
                PickyDockGroupCreatorView(availableSessions: B.dockSessions(), suggestedColor: .blue,
                                          onCreate: { _, _ in }, onCancel: {})
            }
        }
        try StageLayers.renderFixture("bg-org-menu", size: IntermediateDockMenu.size) { IntermediateDockMenu(highlight: -1) }
        try StageLayers.renderFixture("bg-org-menu-archive", size: IntermediateDockMenu.size) { IntermediateDockMenu(highlight: 6) }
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
                completionNotifications: .init(notifyMain: false, notifyMacOS: on, marksUnread: true))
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
