//
//  PickyMainActivityChipPolicyTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickyMainActivityChipPolicyTests {
    @Test func readDetailUsesOnlyLastPathComponentAndTruncatesAtFortyFourCharacters() {
        let filename = String(repeating: "a", count: 50) + ".swift"
        let activity = PickyMainActivity(
            kind: .tool,
            toolCallId: "read-1",
            toolName: "read",
            status: "running",
            argsPreview: "{\"path\":\"Picky/Overlay/\(filename)\"}"
        )

        let model = PickyMainActivityChipModel.chipModel(for: activity)

        #expect(model?.detail == String(filename.prefix(44)) + "…")
        #expect(model?.detail?.contains("Picky/") == false)
    }

    @Test func skillReadShowsSkillNameInsteadOfManifestFilename() {
        let activity = PickyMainActivity(
            kind: .tool,
            toolCallId: "read-skill",
            toolName: "read",
            status: "running",
            argsPreview: #"{"path":"/Users/example/.pi/agent/skills/context7-cli/SKILL.md"}"#
        )

        let model = PickyMainActivityChipModel.chipModel(for: activity)

        #expect(model?.label == "skill")
        #expect(model?.detail == "context7-cli")
    }

    @Test func ordinaryManifestReadKeepsReadToolPresentation() {
        let activity = PickyMainActivity(
            kind: .tool,
            toolCallId: "read-manifest",
            toolName: "read",
            status: "running",
            argsPreview: #"{"path":"docs/SKILL.md"}"#
        )

        let model = PickyMainActivityChipModel.chipModel(for: activity)

        #expect(model?.label == "read")
        #expect(model?.detail == "SKILL.md")
    }

    @Test func bashDetailPrefersTitleOverCommand() {
        let activity = PickyMainActivity(
            kind: .tool,
            toolCallId: "bash-title",
            toolName: "bash",
            status: "running",
            argsPreview: #"{"title":"Run\nfocused test","command":"xcodebuild test"}"#
        )

        #expect(PickyMainActivityChipModel.chipModel(for: activity)?.detail == "Run focused test")
    }

    @Test func bashDetailUsesFirstCommandLineWithoutUserBashPrefix() {
        let activity = PickyMainActivity(
            kind: .tool,
            toolCallId: "bash-command",
            toolName: "bash",
            status: "running",
            argsPreview: #"{"command":"$ pnpm test\nsecond line"}"#
        )

        #expect(PickyMainActivityChipModel.chipModel(for: activity)?.detail == "pnpm test")
    }

    @Test func mcpToolUsesLastNameSegment() {
        let activity = PickyMainActivity(
            kind: .tool,
            toolCallId: "mcp-1",
            toolName: "mcp__orbitlab__slack_searchmessages",
            status: "running",
            argsPreview: #"{"query":"release readiness"}"#
        )

        let model = PickyMainActivityChipModel.chipModel(for: activity)

        #expect(model?.category == .normal)
        #expect(model?.label == "slack_searchmessages")
        #expect(model?.detail == "release readiness")
    }

    @Test func emptyArgsPreviewOmitsDetail() {
        for empty in ["{}", "{ }", "[]", "", "   "] {
            let activity = PickyMainActivity(
                kind: .tool,
                toolCallId: "empty-\(empty.count)",
                toolName: "list_agents",
                status: "running",
                argsPreview: empty
            )
            let model = PickyMainActivityChipModel.chipModel(for: activity)
            #expect(model?.label == "list_agents")
            #expect(model?.detail == nil)
        }
    }

    @Test func nilArgsPreviewOmitsDetail() {
        let activity = PickyMainActivity(
            kind: .tool,
            toolCallId: "noargs-1",
            toolName: "reload_plugins",
            status: "running",
            argsPreview: nil
        )
        let model = PickyMainActivityChipModel.chipModel(for: activity)
        #expect(model?.label == "reload_plugins")
        #expect(model?.detail == nil)
    }

    @Test func pickleToolUsesPickleCategoryAndTitle() {
        let activity = PickyMainActivity(
            kind: .tool,
            toolCallId: "pickle-1",
            toolName: "picky_start_pickle",
            status: "running",
            argsPreview: #"{"title":"Investigate overlay regression"}"#
        )

        let model = PickyMainActivityChipModel.chipModel(for: activity)

        #expect(model?.category == .pickle)
        #expect(model?.detail == "Investigate overlay regression")
    }

    @Test func thinkingDetailFlattensMarkdownAndTruncatesAtSixtyCharacters() {
        let plain = "bold " + String(repeating: "x", count: 70)
        let activity = PickyMainActivity(
            kind: .thinking,
            thinkingPreview: "**bold** " + String(repeating: "x", count: 70)
        )

        let model = PickyMainActivityChipModel.chipModel(for: activity)

        #expect(model?.category == .thinking)
        #expect(model?.label == L10n.t("overlay.activity.thinking"))
        #expect(model?.detail == String(plain.prefix(60)) + "…")
        #expect(model?.isRunning == true)
    }

    @Test func stackKeepsPreviousCompletedToolAndCurrentRunningTool() {
        let firstRunning = tool(id: "tool-1", status: "running")
        let firstSucceeded = tool(id: "tool-1", status: "succeeded")
        let secondRunning = tool(id: "tool-2", status: "running")
        let thirdRunning = tool(id: "tool-3", status: "running")

        let afterFirst = PickyMainActivityStack.apply(firstRunning, to: [])
        let afterCompletion = PickyMainActivityStack.apply(firstSucceeded, to: afterFirst)
        let afterSecond = PickyMainActivityStack.apply(secondRunning, to: afterCompletion)
        let afterThird = PickyMainActivityStack.apply(thirdRunning, to: afterSecond)

        #expect(afterSecond.map(\.toolCallId) == ["tool-1", "tool-2"])
        #expect(afterSecond.map(\.status) == ["succeeded", "running"])
        #expect(afterThird.map(\.toolCallId) == ["tool-2", "tool-3"])
    }

    @Test func stackDiscardsThinkingWhenAToolStarts() {
        let thinking = PickyMainActivity(kind: .thinking, thinkingPreview: "Checking the implementation")
        let tool = self.tool(id: "tool-1", status: "running")

        let stack = PickyMainActivityStack.apply(tool, to: [thinking])

        #expect(stack == [tool])
    }

    @Test func stackUpdatesMatchingToolStatusWithoutDiscardingItsDetail() {
        let running = PickyMainActivity(
            kind: .tool,
            toolCallId: "tool-1",
            toolName: "read",
            status: "running",
            argsPreview: #"{"path":"Picky/Overlay/BlueCursorView.swift"}"#
        )
        let succeeded = PickyMainActivity(kind: .tool, toolCallId: "tool-1", status: "succeeded")

        let stack = PickyMainActivityStack.apply(succeeded, to: [running])

        #expect(stack == [PickyMainActivity(
            kind: .tool,
            toolCallId: "tool-1",
            toolName: "read",
            status: "succeeded",
            argsPreview: #"{"path":"Picky/Overlay/BlueCursorView.swift"}"#
        )])
    }

    // MARK: - Concise cursor chips (messenger UX)

    @Test func conciseChipsShowBashTitleOnlyAndHideUntitledCommands() {
        let titled = concise(.init(kind: .tool, toolCallId: "b1", toolName: "bash", status: "running",
                                   argsPreview: #"{"command":"rg -n label","title":"오버레이 라벨 찾기"}"#))
        #expect(titled.map(\.label) == ["오버레이 라벨 찾기"])
        #expect(titled.first?.detail == nil)

        let untitled = concise(.init(kind: .tool, toolCallId: "b2", toolName: "bash", status: "running",
                                     argsPreview: #"{"command":"git log --oneline -5"}"#))
        #expect(untitled.map(\.label) == [L10n.t("hud.liveStep.working")])
        #expect(untitled.contains { ($0.detail ?? "").contains("git") } == false)
    }

    @Test func conciseChipsNeverShowThinkingText() {
        let models = concise(.init(kind: .thinking, thinkingPreview: "The user wants the pricing header translated"))
        #expect(models.map(\.label) == [L10n.t("overlay.activity.thinking")])
        #expect(models.first?.detail == nil)
    }

    @Test func conciseChipsHideRawToolsButKeepMemoryWebSearchAndMcpServer() {
        // A finished hidden tool keeps the neutral chip until the turn clears the stack.
        #expect(concise(.init(kind: .tool, toolCallId: "t", toolName: "todo_write", status: "completed",
                              argsPreview: #"{"todos":[]}"#)).map(\.label) == [L10n.t("hud.liveStep.working")])
        #expect(PickyMainActivityConcisePolicy.models(for: []).isEmpty)
        #expect(concise(.init(kind: .tool, toolCallId: "m", toolName: "recall", status: "running",
                              argsPreview: #"{"query":"메신저 디자인"}"#)).map(\.detail) == ["메신저 디자인"])
        // memory-layer 0.6+ and vcc-ko 0.2+ renamed their tools; both generations stay memory chips.
        for (name, label) in [("memory_recall", "overlay.activity.memory.recall"), ("session_recall", "overlay.activity.memory.recall"),
                              ("memory_remember", "overlay.activity.memory.remember"), ("memory_forget", "overlay.activity.memory.forget")] {
            #expect(concise(.init(kind: .tool, toolCallId: "m", toolName: name, status: "running",
                                  argsPreview: #"{"query":"q","title":"t"}"#)).map(\.label) == [L10n.t(label)], "\(name)")
        }
        let web = concise(.init(kind: .tool, toolCallId: "w", toolName: "web_search", status: "running",
                                argsPreview: #"{"queries":["SwiftUI TimelineView"]}"#))
        #expect(web.map(\.label) == [L10n.t("overlay.activity.webSearch")])
        #expect(web.map(\.detail) == ["SwiftUI TimelineView"])

        let direct = concise(.init(kind: .tool, toolCallId: "d", toolName: "mcp__orbitlab__jira_search", status: "running",
                                   argsPreview: #"{"jql":"project = PK"}"#))
        let viaCodemode = concise(.init(kind: .tool, toolCallId: "c", toolName: "codemode", status: "running",
                                        argsPreview: #"{"code":"await tools.mcp__orbitlab__jira_search({})"}"#))
        let expected = L10n.t("overlay.activity.mcp", "orbitlab")
        #expect(direct.map(\.label) == [expected])
        #expect(viaCodemode.map(\.label) == [expected])
        #expect(direct.first?.detail == nil)
    }

    @Test func untitledCommandsNameTheAppOrServiceTheyWorkOn() {
        let chrome = L10n.t("deviceControl.activity.operating", "Google Chrome")
        let cases: [(String, String, PickyMainActivityIcon)] = [
            ("picky chrome navigate_page 3 https://github.com", chrome, PickyMainActivityConcisePolicy.chrome),
            ("cd /repo && GH_TOKEN=x gh pr view 812 --json reviews", L10n.t("overlay.activity.github"), .brand(asset: "github-logo", template: true)),
            ("DEVELOPER_DIR=/x xcodebuild -scheme Picky build", L10n.t("overlay.activity.xcodeBuild"), PickyMainActivityConcisePolicy.xcode),
            ("curl -s https://example.com | head", L10n.t("overlay.activity.webPage"), .symbol("globe")),
            ("rg -n liveStep Picky", L10n.t("overlay.activity.readingFiles"), .symbol("doc.text")),
        ]
        for (command, label, icon) in cases {
            let models = concise(bash(command: command))
            #expect(models.map(\.label) == [label], "\(command)")
            #expect(models.first?.icon == icon, "\(command)")
            #expect(models.contains { ($0.detail ?? "").contains("github.com") || $0.label.contains("--json") } == false)
        }
        // Writing a file through a redirect is editing; discarded or merged streams are not.
        let writes = concise(bash(command: "cat > notes.md <<'EOF'"))
        #expect(writes.map(\.label) == [L10n.t("overlay.activity.editingFiles")])
        #expect(writes.first?.icon == .symbol("pencil"))
        #expect(concise(bash(command: "rg -n x Picky 2>/dev/null >&2")).map(\.label) == [L10n.t("overlay.activity.readingFiles")])
        // Programs that tell the user nothing still read "working"; `picky device` has its own chip.
        for command in ["git status --short", "pnpm --dir agentd test", "./scripts/run.sh", "picky device click 3"] {
            #expect(concise(bash(command: command)).map(\.label) == [L10n.t("hud.liveStep.working")], "\(command)")
        }
    }

    @Test func titledCommandKeepsItsTitleAndGainsTheTargetMark() {
        let models = concise(bash(command: "picky chrome navigate_page 3 https://github.com/login", title: "로그인 페이지 열기"))
        #expect(models.map(\.label) == ["로그인 페이지 열기"])
        #expect(models.first?.icon == PickyMainActivityConcisePolicy.chrome)
        #expect(concise(bash(command: "git push", title: "브랜치 올리기")).first?.icon == nil)
    }

    @Test func fileWebAndGoogleToolsReadAsTheirTarget() {
        let cases: [(String, String, PickyMainActivityIcon)] = [
            ("read", "overlay.activity.readingFiles", .symbol("doc.text")),
            ("grep", "overlay.activity.readingFiles", .symbol("doc.text")),
            ("edit", "overlay.activity.editingFiles", .symbol("pencil")),
            ("write", "overlay.activity.editingFiles", .symbol("pencil")),
            ("fetch_content", "overlay.activity.webPage", .symbol("globe")),
            ("google_calendar_list_events", "overlay.activity.calendar", .brand(asset: "google-logo", template: false)),
            ("google_gmail_search", "overlay.activity.mail", .brand(asset: "gmail-logo", template: false)),
            ("google_sheets_read_range", "overlay.activity.documents", .brand(asset: "google-sheets-logo", template: false)),
        ]
        for (name, key, icon) in cases {
            let models = concise(.init(kind: .tool, toolCallId: name, toolName: name, status: "running",
                                       argsPreview: #"{"path":"/Users/me/secret/plan.md","url":"https://example.com/a"}"#))
            #expect(models.map(\.label) == [L10n.t(key)], "\(name)")
            #expect(models.first?.icon == icon, "\(name)")
            #expect(models.first?.detail == nil, "\(name)")
        }
        let fill = concise(.init(kind: .tool, toolCallId: "v", toolName: "vault_browser_fill", status: "running", argsPreview: "{}"))
        #expect(fill.map(\.label) == [L10n.t("deviceControl.activity.operating", "Google Chrome")])
    }

    @Test func consecutiveStepsOnTheSameTargetShowAsOneLine() {
        let read = PickyMainActivity(kind: .tool, toolCallId: "r", toolName: "read", status: "succeeded", argsPreview: #"{"path":"a"}"#)
        let grep = PickyMainActivity(kind: .tool, toolCallId: "g", toolName: "grep", status: "running", argsPreview: #"{"pattern":"x"}"#)
        let edit = PickyMainActivity(kind: .tool, toolCallId: "e", toolName: "edit", status: "running", argsPreview: #"{"path":"a"}"#)

        let same = PickyMainActivityConcisePolicy.models(for: [read, grep])
        #expect(same.map(\.label) == [L10n.t("overlay.activity.readingFiles")])
        #expect(same.map(\.isRunning) == [true])

        let different = PickyMainActivityConcisePolicy.models(for: [read, edit])
        #expect(different.map(\.label) == [L10n.t("overlay.activity.readingFiles"), L10n.t("overlay.activity.editingFiles")])
        #expect(different.map(\.isRunning) == [false, true])

        // Parallel calls: the later one finished first, the earlier one is still running.
        let runningGrep = PickyMainActivity(kind: .tool, toolCallId: "g", toolName: "grep", status: "running", argsPreview: #"{"pattern":"x"}"#)
        let parallel = PickyMainActivityConcisePolicy.models(for: [runningGrep, read])
        #expect(parallel.map(\.label) == [L10n.t("overlay.activity.readingFiles")])
        #expect(parallel.map(\.isRunning) == [true])
    }

    @Test func hiddenRunningToolAfterAFinishedLineStillReadsWorking() {
        let read = PickyMainActivity(kind: .tool, toolCallId: "r", toolName: "read", status: "succeeded", argsPreview: #"{"path":"a"}"#)
        let models = PickyMainActivityConcisePolicy.models(for: [read, bash(command: "pnpm test", id: "p")])
        #expect(models.map(\.label) == [L10n.t("overlay.activity.readingFiles"), L10n.t("hud.liveStep.working")])
        #expect(models.map(\.isRunning) == [false, true])
    }

    @MainActor @Test func cardKeepsOneChromeLineWhenDeviceControlNamesTheSameApp() {
        let cache = PickyMainActivityChipPresentationCache()
        cache.update(activities: [bash(command: "picky chrome click 3 12")], isQuestionPending: false,
                     deviceControl: PickyDeviceControlActivity(appName: "Google Chrome"))
        #expect(cache.presentation.models.map(\.label) == [L10n.t("deviceControl.activity.operating", "Google Chrome")])

        cache.update(activities: [bash(command: "git status")], isQuestionPending: false,
                     deviceControl: PickyDeviceControlActivity(appName: "Safari"))
        #expect(cache.presentation.models.map(\.label) == [L10n.t("hud.liveStep.working"), L10n.t("deviceControl.activity.operating", "Safari")])
    }

    @MainActor @Test func deviceControlNewsAboutTheSameAppStaysOnTheCard() {
        let cache = PickyMainActivityChipPresentationCache()
        let operating = L10n.t("deviceControl.activity.operating", "Google Chrome")
        let otherTab = L10n.t("deviceControl.activity.operatingOtherTab", "Google Chrome")
        cache.update(activities: [bash(command: "picky chrome click 3 12")], isQuestionPending: false,
                     deviceControl: PickyDeviceControlActivity(appName: "Google Chrome", label: otherTab))
        #expect(cache.presentation.models.map(\.label) == [operating, otherTab])

        // A finished Chrome line gives way to the live device control chip instead of hiding it.
        let finished = PickyMainActivity(kind: .tool, toolCallId: "bash", toolName: "bash", status: "succeeded",
                                         argsPreview: bash(command: "picky chrome click 3 12").argsPreview)
        cache.update(activities: [finished], isQuestionPending: false,
                     deviceControl: PickyDeviceControlActivity(appName: "Google Chrome"))
        #expect(cache.presentation.models.map(\.label) == [operating])
        #expect(cache.presentation.models.map(\.isRunning) == [true])

        let waiting = L10n.t("deviceControl.activity.waiting", "Google Chrome")
        cache.update(activities: [finished], isQuestionPending: false,
                     deviceControl: PickyDeviceControlActivity(appName: "Google Chrome", isWaiting: true))
        #expect(cache.presentation.models.map(\.label) == [operating, waiting])
    }

    @MainActor @Test func runningLineKeepsTheTimeItWasFirstSeen() {
        let cache = PickyMainActivityChipPresentationCache()
        let start = Date(timeIntervalSince1970: 1_000)
        let running = bash(command: "xcodebuild build", id: "x")
        cache.update(activities: [running], isQuestionPending: false, now: start)
        cache.update(activities: [running], isQuestionPending: false, now: start.addingTimeInterval(30))
        #expect(cache.presentation.models.first?.startedAt == start)

        let finished = PickyMainActivity(kind: .tool, toolCallId: "x", toolName: "bash", status: "succeeded",
                                         argsPreview: running.argsPreview)
        cache.update(activities: [finished], isQuestionPending: false, now: start.addingTimeInterval(40))
        #expect(cache.presentation.models.first?.startedAt == nil)
        #expect(cache.presentation.models.first?.isRunning == false)
    }

    private func bash(command: String, title: String? = nil, id: String = "bash") -> PickyMainActivity {
        var args = ["command": command]
        if let title { args["title"] = title }
        let data = try! JSONSerialization.data(withJSONObject: args, options: [.sortedKeys])
        return PickyMainActivity(kind: .tool, toolCallId: id, toolName: "bash", status: "running",
                                 argsPreview: String(data: data, encoding: .utf8))
    }

    private func concise(_ activity: PickyMainActivity) -> [PickyMainActivityChipModel] {
        PickyMainActivityConcisePolicy.models(for: [activity])
    }

    private func tool(id: String, status: String) -> PickyMainActivity {
        PickyMainActivity(kind: .tool, toolCallId: id, toolName: "read", status: status)
    }
}
