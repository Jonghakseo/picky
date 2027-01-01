//
//  PickySessionProjectionV2ApplicationTests.swift
//  PickyTests
//

import AppKit
import Combine
import Foundation
import Observation
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickySessionProjectionV2ApplicationTests {
    @Test(arguments: [false, true])
    func restoredSteerDoesNotResurrectOptimisticBubble(snapshotHandoff: Bool) async throws {
        let viewModel = PickyProjectionReplayFixtures.makeViewModel()
        let sessionID = "optimistic-steer"
        apply(snapshot(sessionID: sessionID, title: "Steer", status: .running, revision: 1), to: viewModel)
        let id = viewModel.showOptimisticComposerMessage(text: "restore this steer", sessionID: sessionID)
        let sentAt = try #require(viewModel.optimisticComposerMessages(for: sessionID).first).createdAt
        let date = ISO8601DateFormatter().string(from: sentAt)
        let queue = #"[{"id":"q-1","text":"restore this steer","enqueuedAt":"\#(date)"}]"#
        if snapshotHandoff {
            apply(snapshot(sessionID: sessionID, title: "Steer", status: .running, revision: 2,
                           extraProjectionFields: #","queuedSteers":\#(queue),"queuedFollowUps":[]"#), to: viewModel)
        } else {
            apply(transaction(sessionID: sessionID, baseRevision: 1, revision: 2,
                              mutations: #"[{"type":"queueSet","queuedSteers":\#(queue),"queuedFollowUps":[],"steeringMode":"one-at-a-time","followUpMode":"one-at-a-time"}]"#), to: viewModel)
        }
        // An acknowledgement may arrive after the authoritative queue event.
        viewModel.acceptOptimisticComposerMessage(id: id, sessionID: sessionID)
        try await viewModel.queueCommands.removeQueuedInput(sessionID: sessionID, itemID: "q-1")
        viewModel.appendComposerDraftText("restore this steer", sessionID: sessionID)
        apply(transaction(sessionID: sessionID, baseRevision: 2, revision: 3,
                          mutations: #"[{"type":"queueSet","queuedSteers":[],"queuedFollowUps":[],"steeringMode":"one-at-a-time","followUpMode":"one-at-a-time"}]"#), to: viewModel)

        #expect(viewModel.composerDraftRequest(for: sessionID)?.text == "restore this steer")
        let card = try #require(viewModel.card(sessionID: sessionID))
        #expect(card.queuedSteers.isEmpty)
        let visible = PickyComposerOptimisticMessageVisibility.visible(
            viewModel.optimisticComposerMessages(for: sessionID),
            committedUserMessages: PickyComposerMessageContext(messages: card.messages).submittedUserMessages,
            queuedInputs: card.queuedSteers + card.queuedFollowUps
        )
        #expect(visible.isEmpty, "Restoring a queued message must leave no grey bubble behind")
    }

    @Test func toolHistoryReceivesV2ToolsAndInvalidatesDetailsWhenSourceChanges() throws {
        let presenter = ToolHistoryCapturePresenter()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage(), toolHistoryPresenter: presenter)
        apply(snapshot(sessionID: "tools", title: "Tools", status: .running, revision: 1,
                       extraProjectionFields: #","piSessionFilePath":"/tmp/first.jsonl","tools":[{"toolCallId":"call-1","name":"read","status":"succeeded","resultPreview":"preview"}]"#), to: viewModel)
        viewModel.openToolHistory(sessionID: "tools")
        let model = try #require(presenter.model)
        #expect(model.entries.map(\.id) == ["call-1"])
        let detail = try #require(model.inlineDetail(toolCallID: "call-1"))
        apply(transaction(sessionID: "tools", baseRevision: 1, revision: 2,
                          mutations: #"[{"type":"metaPatch","patch":{"piSessionFilePath":"/tmp/second.jsonl"}},{"type":"toolsSet","tools":[]}]"#), to: viewModel)
        #expect(model.entries.isEmpty)
        #expect(detail.state == .sourceChanged)
        #expect(detail.text.isEmpty)
    }

    @Test func presenceLineOpensTheRequestsThinkingAndCallsInOrderAndKeepsThinkingTheDaemonDrops() throws {
        let presenter = ToolHistoryCapturePresenter()
        let host = ToolCallPanelHostDouble()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage(), toolHistoryPresenter: presenter)
        viewModel.reportSidePanelHost = host
        let messages = #"[{"id":"u0","kind":"user_text","createdAt":"2026-08-25T00:00:00.000Z","text":"Earlier"},{"id":"th0","kind":"agent_thinking","createdAt":"2026-08-25T00:00:00.500Z","text":"Old request"},{"id":"u1","kind":"user_text","createdAt":"2026-08-25T00:00:01.000Z","text":"Look into it"},{"id":"th1","kind":"agent_thinking","createdAt":"2026-08-25T00:00:02.000Z","text":"Check the chip first"},{"id":"th2","kind":"agent_thinking","createdAt":"2026-08-25T00:00:05.000Z","text":"Now the daemon"}]"#
        let tools = #"[{"toolCallId":"old","name":"read","status":"succeeded","startedAt":"2026-08-25T00:00:00.600Z"},{"toolCallId":"call-1","name":"read","status":"succeeded","startedAt":"2026-08-25T00:00:02.000Z"},{"toolCallId":"call-2","name":"bash","status":"succeeded","startedAt":"2026-08-25T00:00:03.000Z"},{"toolCallId":"call-3","name":"bash","status":"running","startedAt":"2026-08-25T00:00:06.000Z"}]"#
        apply(snapshot(sessionID: "calls", title: "Calls", status: .running, revision: 1,
                       extraProjectionFields: #","piSessionFilePath":"/tmp/calls.jsonl","messages":\#(messages),"tools":\#(tools)"#), to: viewModel)

        viewModel.openWorkProcessForCurrentTurn(sessionID: "calls")

        let model = try #require(host.workProcesses.last)
        #expect(presenter.model == nil)
        #expect(model.timeline.items.map(\.id) == ["thought:th1", "tools:call-1", "thought:th2", "tools:call-3"],
                "Only the latest request, a thought before the call it led to")
        #expect(model.timeline.toolCount == 3)

        // The request ends: the daemon drops its thinking messages, and the open panel keeps them.
        apply(transaction(sessionID: "calls", baseRevision: 1, revision: 2, mutations: #"[{"type":"metaPatch","patch":{"status":"completed"}},{"type":"messageRemove","messageId":"th1"},{"type":"messageRemove","messageId":"th2"}]"#), to: viewModel)
        #expect(model.timeline.thoughtCount == 2)

        // A tool line opens that call beside the card, among the request's calls.
        model.openCall("call-2")
        let calls = try #require(host.models.last)
        #expect(calls.selectedID == "call-2")
        #expect(calls.entries.map(\.id) == ["call-1", "call-2", "call-3"])

        host.outcome = .noRoom
        viewModel.openWorkProcessForCurrentTurn(sessionID: "calls")
        #expect(host.workProcesses.count == 1)
        #expect(presenter.model?.entries.map(\.id) == ["call-1", "call-2", "call-3"], "Without room beside the card the window opens")
    }

    @Test func callOpenedFromTheWorkProcessGoesBackToItAndACallFromTheConversationStartsANewPath() throws {
        let controller = PickyReportSidePanelController(
            environment: .init(
                anchor: { _ in .visible(cardFrame: CGRect(x: 700, y: 50, width: 584, height: 700),
                                         visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 900), dockSide: .right) },
                makeHostingView: { _ in NSView() },
                makeViewerModel: { PickyReportViewerModel(title: $0.title, fileURL: $0.fileURL, markdown: $0.markdown) },
                windowing: .init(orderFront: { _ in })
            ),
            state: PickyReportSidePanelState()
        )
        defer { controller.tearDown() }
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage(),
                                      toolHistoryPresenter: ToolHistoryCapturePresenter())
        viewModel.reportSidePanelHost = controller
        let messages = #"[{"id":"u1","kind":"user_text","createdAt":"2026-08-25T00:00:01.000Z","text":"Look into it"},{"id":"th1","kind":"agent_thinking","createdAt":"2026-08-25T00:00:02.000Z","text":"Check the chip first"},{"id":"a1","kind":"agent_activity","createdAt":"2026-08-25T00:00:04.000Z"}]"#
        let tools = #"[{"toolCallId":"call-1","name":"read","status":"succeeded","startedAt":"2026-08-25T00:00:02.500Z"},{"toolCallId":"call-2","name":"bash","status":"running","startedAt":"2026-08-25T00:00:03.000Z"}]"#
        apply(snapshot(sessionID: "calls", title: "Calls", status: .running, revision: 1,
                       extraProjectionFields: #","piSessionFilePath":"/tmp/calls.jsonl","messages":\#(messages),"tools":\#(tools)"#), to: viewModel)

        // The work process alone has nowhere to go back to.
        viewModel.openWorkProcessForCurrentTurn(sessionID: "calls")
        let workProcess = try #require(controller.presentedWorkProcess)
        #expect(controller.backAction == nil)

        // A tool line inside it opens the call on top, with a way back named after the work process.
        workProcess.openCall("call-1")
        #expect(controller.presentedToolCalls?.selectedID == "call-1")
        let back = try #require(controller.backAction)
        #expect(back.destinationTitle == L10n.t("hud.workProcess.title"))

        // The session moves on while the call is on top; going back shows the work process as it is now.
        apply(transaction(sessionID: "calls", baseRevision: 1, revision: 2,
                          mutations: #"[{"type":"toolsSet","tools":[{"toolCallId":"call-1","name":"read","status":"succeeded","startedAt":"2026-08-25T00:00:02.500Z"},{"toolCallId":"call-2","name":"bash","status":"succeeded","startedAt":"2026-08-25T00:00:03.000Z"},{"toolCallId":"call-3","name":"bash","status":"running","startedAt":"2026-08-25T00:00:03.500Z"}]}]"#), to: viewModel)
        back.perform()
        #expect(controller.presentedWorkProcess === workProcess)
        #expect(controller.presentedToolCalls == nil)
        #expect(controller.backAction == nil, "Back disappears once the path has one page")
        #expect(workProcess.timeline.toolCount == 3, "The kept work process followed the session while the call was on top")

        // A call opened from the conversation's activity block starts a new path: no way back.
        workProcess.openCall("call-2")
        #expect(controller.backAction != nil)
        viewModel.openToolCall(sessionID: "calls", messageID: "a1", toolCallID: "call-1")
        #expect(controller.presentedToolCalls?.selectedID == "call-1")
        #expect(controller.backAction == nil)
        #expect(controller.path.count == 1)

        // Closing ends the whole path; opening again starts from an empty one.
        viewModel.openWorkProcessForCurrentTurn(sessionID: "calls")
        try #require(controller.presentedWorkProcess).openCall("call-1")
        #expect(controller.path.count == 2)
        controller.dismissReport()
        #expect(controller.path.isEmpty)
        viewModel.openWorkProcessForCurrentTurn(sessionID: "calls")
        #expect(controller.path.count == 1)
        #expect(controller.backAction == nil)
    }

    @Test func activityAfterASummaryAndASlashCommandListsAndOpensOnlyTheCallsAfterTheSummary() throws {
        try assertActivityCallListMatchesPanel(
            messages: #"[{"id":"u1","kind":"user_text","createdAt":"2026-08-25T00:00:00.000Z","text":"Hi"},{"id":"a0","kind":"agent_activity","createdAt":"2026-08-25T00:00:00.900Z"},{"id":"c1","kind":"command_receipt","createdAt":"2026-08-25T00:00:01.000Z","text":"/review","commandReceipt":{"command":"/review","status":"submitted"}},{"id":"a1","kind":"agent_activity","createdAt":"2026-08-25T00:00:03.000Z"}]"#,
            tools: #"[{"toolCallId":"t05","name":"read","status":"succeeded","startedAt":"2026-08-25T00:00:00.500Z"},{"toolCallId":"t2","name":"bash","status":"succeeded","startedAt":"2026-08-25T00:00:02.000Z"}]"#,
            expected: ["t2"]
        )
    }

    @Test func slashCommandSentMidTurnDoesNotSplitTheActivityBlock() throws {
        try assertActivityCallListMatchesPanel(
            messages: #"[{"id":"u1","kind":"user_text","createdAt":"2026-08-25T00:00:00.000Z","text":"Hi"},{"id":"c1","kind":"command_receipt","createdAt":"2026-08-25T00:00:02.000Z","text":"/steer","commandReceipt":{"command":"/steer","status":"submitted"}},{"id":"a1","kind":"agent_activity","createdAt":"2026-08-25T00:00:04.000Z"}]"#,
            tools: #"[{"toolCallId":"t1","name":"read","status":"succeeded","startedAt":"2026-08-25T00:00:01.000Z"},{"toolCallId":"t3","name":"bash","status":"succeeded","startedAt":"2026-08-25T00:00:03.000Z"}]"#,
            expected: ["t1", "t3"]
        )
    }

    private func assertActivityCallListMatchesPanel(messages: String, tools: String, expected: [String]) throws {
        let host = ToolCallPanelHostDouble()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage(),
                                      toolHistoryPresenter: ToolHistoryCapturePresenter())
        viewModel.reportSidePanelHost = host
        apply(snapshot(sessionID: "cmd", title: "Cmd", status: .completed, revision: 1, extraProjectionFields:
            #","piSessionFilePath":"/tmp/cmd.jsonl","messages":\#(messages),"tools":\#(tools)"#), to: viewModel)
        let card = try #require(viewModel.sessions.first { $0.id == "cmd" })
        let activity = try #require(card.messages.first { $0.id == "a1" })
        let toolStore = PickySessionToolStore()
        toolStore.replace(card.tools)

        // The conversation card builds the list this way, whichever turn group the summary sits in.
        let source = PickyActivityCallSource(activity: activity, sessionID: "cmd", workingDirectory: nil,
                                             toolStore: toolStore, commands: viewModel)
        let listed = card.tools.filter { PickyToolHistoryRenderer.matches(scope: source.scope, tool: $0) }.map(\.toolCallId)
        #expect(listed == expected)
        source.onOpen(expected[0])

        let model = try #require(host.models.last)
        #expect(model.history.scope == source.scope)
        #expect(model.entries.map(\.id) == expected)
        #expect(model.selectedEntry?.id == expected[0])
    }

    /// The reported turn: the Pickle asked a question after 55 calls, ran 3 more once
    /// answered, and a finished background job woke it for 4 more. Each block commits
    /// its own snapshot. The chip read "Completed in 30m 32s · 4 tool calls" because the
    /// registry-backed list drew the stored last block, not the turn's sum. It must show
    /// one chip for the whole turn, the same calls in its list, panel, and window, and
    /// stay one chip while the question waits and after the answer.
    @Test func turnWokenAfterAQuestionAndABackgroundJobShowsOneChipOverTheWholeTurn() async throws {
        let panelHost = ToolCallPanelHostDouble()
        let presenter = ToolHistoryCapturePresenter()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage(),
                                      toolHistoryPresenter: presenter)
        viewModel.reportSidePanelHost = panelHost

        func at(_ time: String) -> String { "2026-12-16T\(time).000Z" }
        func activity(_ id: String, _ time: String, read: Int = 0, bash: Int = 0, edit: Int = 0) -> String {
            #"{"id":"\#(id)","kind":"agent_activity","createdAt":"\#(at(time))","activitySnapshot":{"read":\#(read),"bash":\#(bash),"edit":\#(edit),"write":0,"thinking":0,"other":0}}"#
        }
        let journal = [
            #"{"id":"u0","kind":"user_text","createdAt":"\#(at("07:30:00"))","text":"Earlier request"}"#,
            activity("a0", "07:31:00", read: 1),
            #"{"id":"u1","kind":"user_text","createdAt":"\#(at("07:45:38"))","text":"Ship it"}"#,
            activity("a1", "07:55:52", read: 20, bash: 30, edit: 5),
            #"{"id":"q1","kind":"agent_question","createdAt":"\#(at("07:55:52"))","text":"Which branch?"}"#,
            activity("a2", "08:06:56", bash: 3),
            #"{"id":"s1","kind":"system","createdAt":"\#(at("08:15:10"))","originatedBy":"pi_extension","customType":"bash-async-completion","text":"[bash_async job-1] succeeded"}"#,
            activity("a3", "08:16:10", bash: 4),
        ]
        func tool(_ id: String, _ time: String) -> String {
            #"{"toolCallId":"\#(id)","name":"bash","status":"succeeded","startedAt":"\#(at(time))"}"#
        }
        let earlier = [tool("t-earlier", "07:30:30")]
        let beforeQuestion = (0..<55).map { tool("t1-\($0)", String(format: "07:%02d:%02d", 46 + $0 / 6, ($0 % 6) * 10)) }
        let afterAnswer = (0..<3).map { tool("t2-\($0)", "08:0\($0 + 1):00") }
        let afterJob = (0..<4).map { tool("t3-\($0)", "08:15:\($0 + 2)0") }

        // The registry-backed list, mounted: each leaf reports the chip it hands its content.
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 900),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        func drawnChips(revision: Int, status: PickySessionStatus, messages: ArraySlice<String>,
                        tools: [String]) async throws -> (chips: [PickyActivityChip], count: Int) {
            apply(snapshot(sessionID: "turn", title: "Turn", status: status, revision: revision, extraProjectionFields:
                #","piSessionFilePath":"/tmp/turn.jsonl","messages":[\#(messages.joined(separator: ","))],"tools":[\#(tools.joined(separator: ","))]"#),
                  to: viewModel)
            let card = try #require(viewModel.sessions.first { $0.id == "turn" })
            let store = try #require(viewModel.sessionStore(sessionID: "turn"))
            var drawn: [String: PickyActivityChip] = [:]
            let list = PickyConversationListView(
                session: card, viewModel: viewModel, conversationStore: store.conversationStore, toolStore: store.toolStore,
                onMessageLeafBodyEvaluation: { id, _, _, chip in if let chip { drawn[id] = chip } }
            )
            window.contentView = NSHostingView(rootView: list.frame(width: PickyHUDDockLayout.detailWidth, height: 900))
            for _ in 0..<10 {
                window.contentView?.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(20))
            }
            return (drawn.values.sorted { $0.messageID < $1.messageID }, list.renderSnapshot.activitySummaryCount)
        }
        let earlierChip = PickyActivityChip(messageID: "a0", summary: PickyActivitySummary(read: 1), elapsedSeconds: 60)

        // Waiting for the answer: the calls so far are one chip, 07:45:38 to 07:55:52.
        let waiting = try await drawnChips(revision: 1, status: .waiting_for_input, messages: journal[0..<5],
                                           tools: earlier + beforeQuestion)
        #expect(waiting.count == 2)
        #expect(waiting.chips == [earlierChip, PickyActivityChip(
            messageID: "a1", summary: PickyActivitySummary(edit: 5, bash: 30, read: 20), elapsedSeconds: 10 * 60 + 14)])

        // Answered, the next block joins the same chip.
        let answered = try await drawnChips(revision: 2, status: .completed, messages: journal[0..<6],
                                            tools: earlier + beforeQuestion + afterAnswer)
        #expect(answered.count == 2)
        #expect(answered.chips == [earlierChip, PickyActivityChip(
            messageID: "a2", summary: PickyActivitySummary(edit: 5, bash: 33, read: 20), elapsedSeconds: 21 * 60 + 18)])

        // Woken by the finished job: still one chip, "30m 32s · 62 tool calls", not the last block's 4.
        let woken = try await drawnChips(revision: 3, status: .completed, messages: journal[0..<8],
                                         tools: earlier + beforeQuestion + afterAnswer + afterJob)
        #expect(woken.count == 2)
        #expect(woken.chips == [earlierChip, PickyActivityChip(
            messageID: "a3", summary: PickyActivitySummary(edit: 5, bash: 37, read: 20), elapsedSeconds: 30 * 60 + 32)])

        // Its list, the call it opens beside the card, and the window cut the same 62 calls.
        let card = try #require(viewModel.sessions.first { $0.id == "turn" })
        let lastBlock = try #require(card.messages.first { $0.id == "a3" })
        let toolStore = try #require(viewModel.sessionStore(sessionID: "turn")).toolStore
        let source = PickyActivityCallSource(activity: lastBlock, sessionID: "turn", workingDirectory: nil,
                                             toolStore: toolStore, commands: viewModel)
        let listed = card.tools.filter { PickyToolHistoryRenderer.matches(scope: source.scope, tool: $0) }.map(\.toolCallId)
        #expect(listed.count == 62)
        #expect(!listed.contains("t-earlier"))
        source.onOpen("t1-0")
        #expect(try #require(panelHost.models.last).entries.count == 62)
        viewModel.openToolHistoryForAgentActivity(sessionID: "turn", messageID: "a3")
        #expect(try #require(presenter.model).entries.count == 62)
    }

    /// A turn longer than the history window's message budget is cut through, so its request
    /// and first block leave the list. The chip still counts and times the whole turn, the
    /// same calls its list, panel, and window open from the session's full messages.
    @Test func turnCutByTheHistoryWindowStillChipsTheWholeTurn() async throws {
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage())
        func at(_ second: Int) -> String {
            ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: 1_800_000_000 + TimeInterval(second)))
        }
        func activity(_ id: String, _ second: Int, bash: Int) -> String {
            #"{"id":"\#(id)","kind":"agent_activity","createdAt":"\#(at(second))","activitySnapshot":{"read":0,"bash":\#(bash),"edit":0,"write":0,"thinking":0,"other":0}}"#
        }
        let replies = (0..<PickyConversationHistoryWindowPolicy.messageBudget).map {
            #"{"id":"r\#($0)","kind":"agent_text","createdAt":"\#(at(700 + $0))","text":"step \#($0)"}"#
        }
        let journal = [#"{"id":"u1","kind":"user_text","createdAt":"\#(at(0))","text":"Long run"}"#, activity("a1", 600, bash: 55)]
            + replies + [activity("a2", 1_000, bash: 7)]
        let tools = (0..<55).map { #"{"toolCallId":"t1-\#($0)","name":"bash","status":"succeeded","startedAt":"\#(at(10 + $0))"}"# }
            + (0..<7).map { #"{"toolCallId":"t2-\#($0)","name":"bash","status":"succeeded","startedAt":"\#(at(900 + $0))"}"# }
        apply(snapshot(sessionID: "long", title: "Long", status: .completed, revision: 1, extraProjectionFields:
            #","piSessionFilePath":"/tmp/long.jsonl","messages":[\#(journal.joined(separator: ","))],"tools":[\#(tools.joined(separator: ","))]"#),
              to: viewModel)
        let card = try #require(viewModel.sessions.first { $0.id == "long" })
        let store = try #require(viewModel.sessionStore(sessionID: "long"))

        var drawn: [String: PickyActivityChip] = [:]
        let list = PickyConversationListView(
            session: card, viewModel: viewModel, conversationStore: store.conversationStore, toolStore: store.toolStore,
            onMessageLeafBodyEvaluation: { id, _, _, chip in if let chip { drawn[id] = chip } }
        )
        #expect(!list.visibleMessages.contains { $0.id == "u1" || $0.id == "a1" }, "the window must cut the turn")
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: PickyHUDDockLayout.detailWidth, height: 900),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.contentView = NSHostingView(rootView: list.frame(width: PickyHUDDockLayout.detailWidth, height: 900))
        for _ in 0..<10 {
            window.contentView?.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(drawn["a2"] == PickyActivityChip(messageID: "a2", summary: PickyActivitySummary(bash: 62), elapsedSeconds: 1_000))

        let lastBlock = try #require(card.messages.first { $0.id == "a2" })
        let source = PickyActivityCallSource(activity: lastBlock, sessionID: "long", workingDirectory: nil,
                                             toolStore: store.toolStore, commands: viewModel)
        #expect(card.tools.filter { PickyToolHistoryRenderer.matches(scope: source.scope, tool: $0) }.count == 62)
    }

    @Test func toolHistoryReceivesWorkingDirectoryForRelativeFileActions() throws {
        let presenter = ToolHistoryCapturePresenter()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage(), toolHistoryPresenter: presenter)
        apply(snapshot(sessionID: "files", title: "Files", status: .running, revision: 1,
                       extraProjectionFields: #","cwd":"/tmp/project""#), to: viewModel)
        viewModel.openToolHistory(sessionID: "files")
        let model = try #require(presenter.model)
        #expect(PickyToolHistoryFilePathPolicy.urlToOpen(for: "src/file.swift", workingDirectory: model.workingDirectory)?.path == "/tmp/project/src/file.swift")
        apply(transaction(sessionID: "files", baseRevision: 1, revision: 2,
                          mutations: #"[{"type":"metaPatch","patch":{"cwd":"/tmp/other"}}]"#), to: viewModel)
        #expect(PickyToolHistoryFilePathPolicy.urlToOpen(for: "src/file.swift", workingDirectory: model.workingDirectory)?.path == "/tmp/other/src/file.swift")
    }

    @Test func assistantRepliesKeepExpandedGroupRowsInPersistedOrder() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let client = FakePickyAgentClient()
        let host = DockHostDouble(layout: PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "group", name: "Work", color: .blue,
                                  memberSessionIDs: ["older", "newer", "archived"], isCollapsed: false))
        ]))
        let layoutStore = FakeDockLayoutCopyStore()
        let viewModel = makeViewModel(client: client, storage: storage, dockLayoutStore: layoutStore)
        host.attach(viewModel)
        host.install(on: client)
        host.connect()
        apply(snapshot(sessionID: "older", title: "Older", status: .running, revision: 1), to: viewModel)
        apply(snapshot(sessionID: "newer", title: "Newer", status: .completed, revision: 1), to: viewModel)
        apply(snapshot(sessionID: "archived", title: "Archived", status: .completed, revision: 1, archived: true), to: viewModel)
        viewModel.flushDockStateForTesting()
        let persisted = viewModel.dockLayout
        let savedCount = layoutStore.mirroredLayouts.count

        func renderedRows() -> [String] {
            let snapshot = viewModel.dockState.snapshot
            return PickyDockProjector.project(
                layout: snapshot.dockLayout,
                visibleSessionIDs: snapshot.activeSessions.map(\.id)
            ).visibleMemberIDs(inGroup: "group")
        }

        #expect(renderedRows() == ["older", "newer"])
        apply(transaction(sessionID: "newer", baseRevision: 1, revision: 2,
                          mutations: #"[{"type":"metaPatch","patch":{"updatedAt":"2026-08-25T00:00:02.000Z"}},{"type":"messageAppend","message":{"id":"newer-reply","kind":"agent_text","createdAt":"2026-08-25T00:00:02.000Z","text":"Reply"}}]"#), to: viewModel)
        viewModel.flushDockStateForTesting()
        // A reply never reorders rows a user may have arranged by hand, and
        // never writes the dock layout.
        #expect(renderedRows() == ["older", "newer"])
        #expect(viewModel.dockLayout == persisted)
        #expect(layoutStore.mirroredLayouts.count == savedCount)
        #expect(host.commands.isEmpty)

        let unchangedSnapshot = viewModel.dockState.snapshot
        apply(transaction(sessionID: "older", baseRevision: 1, revision: 2,
                          mutations: #"[{"type":"metaPatch","patch":{"updatedAt":"2026-08-25T00:00:06.000Z"}}]"#), to: viewModel)
        viewModel.flushDockStateForTesting()
        #expect(viewModel.dockState.snapshot == unchangedSnapshot)
    }

    @Test func bootstrapSnapshotsInstallCardsWithoutHistoricalAttentionEffects() throws {
        let notifications = PickyNoopNotificationCenter()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickyProjectionReplayFixtures.makeViewModel(
            notificationCenter: notifications,
            sessionProjectionStorage: storage
        )

        apply(snapshot(sessionID: "session-a", title: "Historical completion", status: .completed, revision: 4), to: viewModel)
        apply(snapshot(sessionID: "session-b", title: "Running work", status: .running, revision: 7), to: viewModel)

        #expect(Set(viewModel.sessions.map(\.id)) == ["session-a", "session-b"])
        #expect(storage.registry.sessionStore(sessionID: "session-a").metaStore.metadataState.loadedValue?.revision == 4)
        #expect(notifications.delivered.isEmpty)
        #expect(viewModel.pendingDoneFlashSessionIDs.isEmpty)
        #expect(viewModel.unreadSessionIDs.isEmpty)
    }

    @Test(arguments: [PickySessionStatus.failed, .waiting_for_input])
    func openCardConsumesLiveAlertsWithoutDelayingThemUntilAfterClose(status: PickySessionStatus) throws {
        let visibility = PickyHUDActualPanelVisibilityStore()
        visibility.setVisible(true, for: 1)
        visibility.setOpenedSession("session-a", for: 1)
        let notifications = PickyNoopNotificationCenter()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(
            client: FakePickyAgentClient(), storage: storage,
            notificationCenter: notifications,
            isConversationCardVisible: { visibility.isConversationCardVisible(sessionID: $0) }
        )
        apply(snapshot(sessionID: "session-a", title: "Work", status: .running, revision: 1), to: viewModel)
        let request = status == .waiting_for_input
            ? #"{"id":"request-1","sessionId":"session-a","method":"confirm","prompt":"Continue?","createdAt":"2026-08-25T00:00:01.000Z"}"#
            : "null"
        let alertMutations = #"[{"type":"metaPatch","patch":{"status":"\#(status.rawValue)"}},{"type":"extensionUiRequestSet","request":\#(request)}]"#

        apply(transaction(sessionID: "session-a", baseRevision: 1, revision: 2, mutations: alertMutations), to: viewModel)
        #expect(notifications.delivered.isEmpty)
        #expect(storage.session(id: "session-a")?.status == status)
        if status == .waiting_for_input {
            #expect(viewModel.sessionCard(sessionID: "session-a")?.pendingExtensionUiRequest?.id == "request-1")
        }

        visibility.setOpenedSession(nil, for: 1)
        apply(transaction(sessionID: "session-a", baseRevision: 2, revision: 3, mutations: alertMutations), to: viewModel)
        apply(snapshot(sessionID: "session-a", title: "Recovered", status: status, revision: 4,
                       extraProjectionFields: #", "pendingExtensionUiRequest":\#(request)"#), to: viewModel)
        #expect(notifications.delivered.isEmpty)

        apply(transaction(sessionID: "session-a", baseRevision: 4, revision: 5,
                          mutations: #"[{"type":"metaPatch","patch":{"status":"running"}},{"type":"extensionUiRequestSet","request":null}]"#), to: viewModel)
        let nextAlert = alertMutations.replacingOccurrences(of: "request-1", with: "request-2")
        apply(transaction(sessionID: "session-a", baseRevision: 5, revision: 6, mutations: nextAlert), to: viewModel)
        let expectedIdentifier = status == .failed ? "session-a:failed" : "session-a:waiting:request-2"
        #expect(notifications.delivered.map(\.identifier) == [expectedIdentifier])
    }

    @Test(arguments: [PickySessionStatus.failed, .waiting_for_input])
    func anotherOpenCardOrHiddenHUDStillDeliversLiveAlerts(status: PickySessionStatus) throws {
        for (openedSessionID, isVisible) in [("other", true), ("session-a", false)] {
            let visibility = PickyHUDActualPanelVisibilityStore()
            visibility.setVisible(isVisible, for: 1)
            visibility.setOpenedSession(openedSessionID, for: 1)
            let notifications = PickyNoopNotificationCenter()
            let viewModel = makeViewModel(
                client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage(),
                notificationCenter: notifications,
                isConversationCardVisible: { visibility.isConversationCardVisible(sessionID: $0) }
            )
            apply(snapshot(sessionID: "session-a", title: "Work", status: .running, revision: 1), to: viewModel)
            let request = status == .waiting_for_input
                ? #"{"id":"request-1","sessionId":"session-a","method":"confirm","prompt":"Continue?","createdAt":"2026-08-25T00:00:01.000Z"}"#
                : "null"
            apply(transaction(sessionID: "session-a", baseRevision: 1, revision: 2,
                              mutations: #"[{"type":"metaPatch","patch":{"status":"\#(status.rawValue)"}},{"type":"extensionUiRequestSet","request":\#(request)}]"#), to: viewModel)

            let expectedIdentifier = status == .failed ? "session-a:failed" : "session-a:waiting:request-1"
            #expect(notifications.delivered.map(\.identifier) == [expectedIdentifier])
            #expect(viewModel.sessionCard(sessionID: "session-a")?.status == status)
        }
    }

    @Test func acceptedPrimaryBootstrapCompletionRemovesOnlyExplicitlyRemovedMembershipAndUnblocksLoading() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let archiveStore = V2ArchiveStore()
        let client = FakePickyAgentClient()
        let host = DockHostDouble(layout: PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "existing-group", name: "Existing", color: .blue, memberSessionIDs: ["keep", "stale"]))
        ]))
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archiveStore)
        host.attach(viewModel)
        host.install(on: client)
        host.connect()
        apply(snapshot(sessionID: "keep", title: "Keep", status: .running, revision: 1), to: viewModel)
        apply(snapshot(sessionID: "stale", title: "Stale", status: .completed, revision: 1), to: viewModel)
        viewModel.archive(sessionID: "stale")
        #expect(storage.session(id: "stale") != nil)

        viewModel.applySessionProjectionBootstrapCompletion(removedSessionIDs: ["stale"])

        #expect(storage.session(id: "keep") != nil)
        #expect(storage.session(id: "stale") == nil)
        #expect(!archiveStore.manuallyArchivedSessionIDs.contains("stale"))
        #expect(!viewModel.isLoadingInitialSessionSnapshot)
        // The app does not edit the layout for the Host: the group is as the Host holds it until the Host says otherwise.
        #expect(host.commands.isEmpty)
        #expect(viewModel.dockLayout.group(withID: "existing-group")?.memberSessionIDs == ["keep", "stale"])
        host.publish(PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "existing-group", name: "Existing", color: .blue, memberSessionIDs: ["keep"]))
        ]))
        let survivingGroup = try #require(viewModel.dockLayout.group(withID: "existing-group"))
        #expect(survivingGroup.name == "Existing")
        #expect(survivingGroup.color == .blue)
        #expect(survivingGroup.memberSessionIDs == ["keep"])
    }

    @Test func authoritativeBootstrapRemovalPublishesMonotonicHUDRemovalEvent() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(sessionID: "removed", title: "Removed", status: .running, revision: 1), to: viewModel)
        apply(snapshot(sessionID: "next", title: "Next", status: .running, revision: 1), to: viewModel)

        viewModel.applySessionProjectionBootstrapCompletion(removedSessionIDs: ["removed"])
        viewModel.flushDockStateForTesting()
        let first = try #require(viewModel.dockState.snapshot.authoritativeRemovalEvent)
        #expect(first.sessionIDs == ["removed"])

        viewModel.applySessionProjectionBootstrapCompletion(removedSessionIDs: ["next"])
        viewModel.flushDockStateForTesting()
        let second = try #require(viewModel.dockState.snapshot.authoritativeRemovalEvent)
        #expect(second.revision > first.revision)
        #expect(second.sessionIDs == ["next"])
    }

    @Test func aCurrentBootstrapSnapshotUnblocksInitialLoading() {
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage())
        viewModel.isLoadingInitialSessionSnapshot = true

        viewModel.handleSessionProjectionSnapshotReceived()

        #expect(!viewModel.isLoadingInitialSessionSnapshot)
    }

    @Test func sequentialV2BootstrapKeepsGroupMembersNotYetProjectedAndWritesNothing() throws {
        let client = FakePickyAgentClient()
        let host = DockHostDouble(layout: PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "existing-group", name: "Existing", color: .blue, memberSessionIDs: ["session-a", "session-b"]))
        ]))
        let viewModel = makeViewModel(client: client, storage: PickyRegistrySessionProjectionStorage())
        host.attach(viewModel)
        host.install(on: client)
        host.connect()

        apply(snapshot(sessionID: "session-a", title: "A", status: .running, revision: 1), to: viewModel)
        #expect(host.commands.isEmpty)

        apply(snapshot(sessionID: "session-b", title: "B", status: .running, revision: 1), to: viewModel)
        #expect(host.commands.isEmpty)

        #expect(viewModel.dockLayout.group(withID: "existing-group")?.memberSessionIDs == ["session-a", "session-b"])
        #expect(viewModel.dockLayout.container(forSessionID: "session-a") == .group(id: "existing-group", memberIndex: 0))
        #expect(viewModel.dockLayout.container(forSessionID: "session-b") == .group(id: "existing-group", memberIndex: 1))
    }



    @Test func archiveTransactionRemovesSessionFromDockWithoutWaitingForAnotherActivePublication() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickyProjectionReplayFixtures.makeViewModel(sessionProjectionStorage: storage)
        apply(snapshot(sessionID: "session-a", title: "A", status: .completed, revision: 1), to: viewModel)
        apply(snapshot(sessionID: "session-b", title: "B", status: .running, revision: 1), to: viewModel)
        viewModel.flushDockStateForTesting()

        apply(transaction(
            sessionID: "session-a",
            baseRevision: 1,
            revision: 2,
            mutations: #"[{"type":"metaPatch","patch":{"archived":true,"archivedAt":"2026-08-25T00:00:02.000Z"}}]"#
        ), to: viewModel)
        viewModel.flushDockStateForTesting()

        #expect(storage.registry.activeSessionIDs == ["session-b"])
        #expect(storage.registry.archivedSessionIDs == ["session-a"])
        #expect(viewModel.sessions.map(\.id) == ["session-b"])
        #expect(viewModel.archivedSessions.map(\.id) == ["session-a"])
        #expect(viewModel.dockState.snapshot.activeSessions.map(\.id) == ["session-b"])
    }

    @Test func archivedListShowsMostRecentlyArchivedFirst() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickyProjectionReplayFixtures.makeViewModel(sessionProjectionStorage: storage)
        for id in ["session-a", "session-b", "session-c"] {
            apply(snapshot(sessionID: id, title: id, status: .completed, revision: 1), to: viewModel)
        }

        // Same createdAt for all, so creation order cannot explain the result.
        apply(transaction(
            sessionID: "session-a",
            baseRevision: 1,
            revision: 2,
            mutations: #"[{"type":"metaPatch","patch":{"archived":true,"archivedAt":"2000-01-01T00:00:01.000Z"}}]"#
        ), to: viewModel)
        apply(transaction(
            sessionID: "session-b",
            baseRevision: 1,
            revision: 2,
            mutations: #"[{"type":"metaPatch","patch":{"archived":true,"archivedAt":"2000-01-01T00:00:02.000Z"}}]"#
        ), to: viewModel)
        #expect(viewModel.archivedSessions.map(\.id) == ["session-b", "session-a"])

        // A local archive lands on top before the daemon confirms it.
        viewModel.archive(sessionID: "session-c")
        #expect(storage.registry.archivedSessionIDs == ["session-c", "session-b", "session-a"])
        #expect(viewModel.archivedSessions.map(\.id) == ["session-c", "session-b", "session-a"])
    }

    @Test func unarchiveTransactionUpdatesBothActiveAndArchivedFacades() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickyProjectionReplayFixtures.makeViewModel(sessionProjectionStorage: storage)
        apply(snapshot(sessionID: "session-a", title: "A", status: .completed, revision: 1), to: viewModel)
        apply(transaction(
            sessionID: "session-a",
            baseRevision: 1,
            revision: 2,
            mutations: #"[{"type":"metaPatch","patch":{"archived":true,"archivedAt":"2026-08-25T00:00:02.000Z"}}]"#
        ), to: viewModel)

        apply(transaction(
            sessionID: "session-a",
            baseRevision: 2,
            revision: 3,
            mutations: #"[{"type":"metaPatch","patch":{"archived":false,"archivedAt":null}}]"#
        ), to: viewModel)
        viewModel.flushDockStateForTesting()

        #expect(storage.registry.activeSessionIDs == ["session-a"])
        #expect(storage.registry.archivedSessionIDs.isEmpty)
        #expect(viewModel.sessions.map(\.id) == ["session-a"])
        #expect(viewModel.archivedSessions.isEmpty)
        #expect(viewModel.dockState.snapshot.activeSessions.map(\.id) == ["session-a"])
    }

    @Test func archiveTransactionClearsSelectionAndInputTargetForTheRemovedSession() async throws {
        let selectionStore = V2SelectionStore()
        let viewModel = makeViewModel(
            client: FakePickyAgentClient(),
            storage: PickyRegistrySessionProjectionStorage(),
            selectionStore: selectionStore
        )
        apply(snapshot(sessionID: "session-a", title: "A", status: .running, revision: 1), to: viewModel)
        viewModel.select(sessionID: "session-a")
        viewModel.toggleScreenContextTarget(sessionID: "session-a")

        apply(transaction(
            sessionID: "session-a",
            baseRevision: 1,
            revision: 2,
            mutations: #"[{"type":"metaPatch","patch":{"archived":true}}]"#
        ), to: viewModel)

        #expect(viewModel.selectedSessionID == nil)
        #expect(selectionStore.selectedSessionID == nil)
        #expect(viewModel.screenContextTargetSessionID == nil)
        #expect(selectionStore.screenContextTargetSessionID == nil)
    }

    @Test func transactionUpdatesOnlyItsSessionStoreAndPreservesMessageLeafIdentity() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickyProjectionReplayFixtures.makeViewModel(sessionProjectionStorage: storage)
        apply(snapshot(sessionID: "session-a", title: "A", status: .running, revision: 1), to: viewModel)
        apply(snapshot(sessionID: "session-b", title: "B", status: .running, revision: 1), to: viewModel)
        let unrelated = storage.registry.sessionStore(sessionID: "session-b")
        let invalidations = ProjectionInvalidationCounter()
        withObservationTracking { _ = unrelated.metaStore.metadataState } onChange: { invalidations.increment() }

        apply(transaction(
            sessionID: "session-a",
            baseRevision: 1,
            revision: 2,
            mutations: #"[{"type":"metaPatch","patch":{"title":"Renamed"}},{"type":"messageAppend","message":{"id":"message-1","kind":"agent_text","createdAt":"2026-08-25T00:00:01.000Z","text":"Streaming"}},{"type":"messageReplace","messageId":"message-1","message":{"id":"message-1","kind":"agent_text","createdAt":"2026-08-25T00:00:01.000Z","text":"Complete"}}]"#
        ), to: viewModel)

        #expect(viewModel.sessions.first { $0.id == "session-a" }?.title == "Renamed")
        #expect(storage.registry.sessionStore(sessionID: "session-a").conversationStore.messageStore(id: "message-1").messageState.loadedValue?.text == "Complete")
        #expect(invalidations.count == 0)
    }

    @Test func terminalSyncOutcomeUpdatesOnlyItsV2Store() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(
            sessionID: "session-a",
            title: "Terminal sync",
            status: .completed,
            revision: 7,
            extraProjectionFields: ",\"finalAnswer\":\"Finished answer\",\"logs\":[\"pi session: /tmp/a.jsonl\"],\"tools\":[{\"toolCallId\":\"tool-a\",\"name\":\"bash\",\"status\":\"succeeded\"}]"
        ), to: viewModel)
        apply(snapshot(sessionID: "session-b", title: "Unrelated", status: .running, revision: 9), to: viewModel)
        let addressed = storage.registry.sessionStore(sessionID: "session-a")
        let unrelated = storage.registry.sessionStore(sessionID: "session-b")

        viewModel.apply(.protocolEvent(PickyEventEnvelope(
            id: "terminal-sync-outcome",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionReplayFixtures.terminalDate,
            event: .terminalSessionSyncOutcome(terminalSyncOutcome(sessionID: "session-a", importedMessageCount: 2))
        )))

        #expect(viewModel.sessions.first { $0.id == "session-a" }?.lastTerminalSyncOutcome?.importedMessageCount == 2)
        #expect(addressed.metaStore.metadataState.loadedValue?.revision == 7)
        #expect(addressed.materializedAgentSessionSummary()?.finalAnswer == "Finished answer")
        #expect(addressed.logStore.logsState.loadedValue == ["pi session: /tmp/a.jsonl"])
        #expect(addressed.toolStore.toolsState.loadedValue?.map(\.toolCallId) == ["tool-a"])
        #expect(unrelated === storage.registry.sessionStore(sessionID: "session-b"))
        #expect(unrelated.metaStore.metadataState.loadedValue?.revision == 9)
    }

    @Test func gapRequestsOneRecoveryAndMatchingSnapshotReplaysBufferedTransaction() async throws {
        let client = FakePickyAgentClient()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage)
        apply(snapshot(sessionID: "session-a", title: "Initial", status: .running, revision: 1), to: viewModel)

        apply(transaction(sessionID: "session-a", baseRevision: 3, revision: 4, mutations: #"[{"type":"metaPatch","patch":{"title":"Recovered"}}]"#), to: viewModel)
        apply(transaction(sessionID: "session-a", baseRevision: 4, revision: 5, mutations: #"[{"type":"metaPatch","patch":{"lastSummary":"Replay complete"}}]"#), to: viewModel)
        for _ in 0..<8 { await Task.yield() }

        let request = try #require(client.sentCommands.first { $0.type == .getSessionProjectionSnapshot })
        #expect(client.sentCommands.filter { $0.type == .getSessionProjectionSnapshot }.count == 1)
        #expect(request.sessionId == "session-a")
        #expect(request.requestId != nil)

        apply(snapshot(sessionID: "session-a", title: "Initial", status: .running, revision: 3, requestID: request.requestId), to: viewModel)

        let card = try #require(viewModel.sessions.first { $0.id == "session-a" })
        #expect(card.title == "Recovered")
        #expect(card.lastSummary == "Replay complete")
        #expect(storage.registry.sessionStore(sessionID: "session-a").metaStore.metadataState.loadedValue?.revision == 5)
    }

    @Test func correlatedProjectionRecoveryErrorRetriesWithTheRequestAsCommandID() async throws {
        let client = FakePickyAgentClient()
        let viewModel = makeViewModel(client: client, storage: PickyRegistrySessionProjectionStorage())
        apply(snapshot(sessionID: "session-a", title: "Initial", status: .running, revision: 1), to: viewModel)
        apply(transaction(sessionID: "session-a", baseRevision: 3, revision: 4, mutations: #"[{"type":"metaPatch","patch":{"title":"Buffered"}}]"#), to: viewModel)
        await waitUntil { client.sentCommands.filter { $0.type == .getSessionProjectionSnapshot }.count == 1 }

        let firstRequest = try #require(client.sentCommands.first { $0.type == .getSessionProjectionSnapshot })
        #expect(firstRequest.id == firstRequest.requestId)
        viewModel.apply(.protocolEvent(PickyEventEnvelope(
            id: "recovery-error",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionReplayFixtures.terminalDate,
            event: .error(PickyErrorEvent(code: "bad_message", message: "Unknown session", commandId: firstRequest.id))
        )))

        await waitUntil { client.sentCommands.filter { $0.type == .getSessionProjectionSnapshot }.count == 2 }
        let retryRequest = try #require(client.sentCommands.last { $0.type == .getSessionProjectionSnapshot })
        #expect(retryRequest.id == retryRequest.requestId)
        #expect(retryRequest.id != firstRequest.id)
    }

    @Test func recoverySnapshotUnarchivesAndReplaysBufferedTransactionAfterAGap() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = V2ArchiveStore()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archiveStore)
        apply(snapshot(sessionID: "session-a", title: "Archived", status: .completed, revision: 3, archived: true), to: viewModel)

        // Revision 4 unarchived the session but was missed. Revision 5 creates
        // the gap, and revision 6 must still replay after recovery installs 5.
        apply(transaction(sessionID: "session-a", baseRevision: 4, revision: 5, mutations: #"[{"type":"metaPatch","patch":{"lastSummary":"Gap detected"}}]"#), to: viewModel)
        apply(transaction(sessionID: "session-a", baseRevision: 5, revision: 6, mutations: #"[{"type":"metaPatch","patch":{"title":"Replayed"}}]"#), to: viewModel)
        await waitUntil { client.sentCommands.contains { $0.type == .getSessionProjectionSnapshot } }

        let request = try #require(client.sentCommands.first { $0.type == .getSessionProjectionSnapshot })
        apply(snapshot(sessionID: "session-a", title: "Recovered", status: .completed, revision: 5, requestID: request.requestId, archived: false), to: viewModel)

        #expect(archiveStore.manuallyArchivedSessionIDs.isEmpty)
        #expect(storage.registry.activeSessionIDs == ["session-a"])
        #expect(storage.registry.archivedSessionIDs.isEmpty)
        #expect(viewModel.sessions.map(\.id) == ["session-a"])
        #expect(viewModel.archivedSessions.isEmpty)
        #expect(viewModel.sessions.first?.title == "Replayed")
        #expect(storage.registry.sessionStore(sessionID: "session-a").metaStore.metadataState.loadedValue?.revision == 6)
    }

    @Test func recoverySnapshotWithUnchangedPiSessionPathPreservesTerminalSyncOutcome() async throws {
        let client = FakePickyAgentClient()
        let viewModel = makeViewModel(client: client, storage: PickyRegistrySessionProjectionStorage())
        apply(snapshot(
            sessionID: "session-a",
            title: "Initial",
            status: .running,
            revision: 1,
            extraProjectionFields: ",\"piSessionFilePath\":\"/tmp/session-a.jsonl\""
        ), to: viewModel)
        viewModel.apply(.protocolEvent(PickyEventEnvelope(
            id: "terminal-sync-outcome",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionReplayFixtures.terminalDate,
            event: .terminalSessionSyncOutcome(terminalSyncOutcome(sessionID: "session-a", importedMessageCount: 2))
        )))
        apply(transaction(sessionID: "session-a", baseRevision: 2, revision: 3, mutations: "[{\"type\":\"metaPatch\",\"patch\":{\"title\":\"Buffered\"}}]"), to: viewModel)
        await waitUntil { client.sentCommands.contains { $0.type == .getSessionProjectionSnapshot } }
        let request = try #require(client.sentCommands.first { $0.type == .getSessionProjectionSnapshot })

        apply(snapshot(
            sessionID: "session-a",
            title: "Recovered",
            status: .running,
            revision: 2,
            requestID: request.requestId,
            extraProjectionFields: ",\"piSessionFilePath\":\"/tmp/session-a.jsonl\""
        ), to: viewModel)

        #expect(viewModel.sessions.first?.lastTerminalSyncOutcome?.importedMessageCount == 2)
    }

    @Test func recoverySnapshotWithChangedPiSessionPathClearsTerminalSyncOutcome() async throws {
        let client = FakePickyAgentClient()
        let viewModel = makeViewModel(client: client, storage: PickyRegistrySessionProjectionStorage())
        apply(snapshot(
            sessionID: "session-a",
            title: "Initial",
            status: .running,
            revision: 1,
            extraProjectionFields: ",\"piSessionFilePath\":\"/tmp/old-session.jsonl\""
        ), to: viewModel)
        viewModel.apply(.protocolEvent(PickyEventEnvelope(
            id: "terminal-sync-outcome",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionReplayFixtures.terminalDate,
            event: .terminalSessionSyncOutcome(terminalSyncOutcome(sessionID: "session-a", importedMessageCount: 2))
        )))
        apply(transaction(sessionID: "session-a", baseRevision: 2, revision: 3, mutations: "[{\"type\":\"metaPatch\",\"patch\":{\"title\":\"Buffered\"}}]"), to: viewModel)
        await waitUntil { client.sentCommands.contains { $0.type == .getSessionProjectionSnapshot } }
        let request = try #require(client.sentCommands.first { $0.type == .getSessionProjectionSnapshot })

        apply(snapshot(
            sessionID: "session-a",
            title: "Replacement",
            status: .running,
            revision: 2,
            requestID: request.requestId,
            extraProjectionFields: ",\"piSessionFilePath\":\"/tmp/new-session.jsonl\""
        ), to: viewModel)

        #expect(viewModel.sessions.first?.piSessionFilePath == "/tmp/new-session.jsonl")
        #expect(viewModel.sessions.first?.lastTerminalSyncOutcome == nil)
    }

    @Test func localArchiveMembershipChangesPreserveV2StoresThroughUnarchiveAndRollback() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = V2ArchiveStore()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archiveStore)
        apply(snapshot(
            sessionID: "session-a",
            title: "Archive",
            status: .completed,
            revision: 7,
            archived: false,
            extraProjectionFields: ",\"finalAnswer\":\"Archived answer\",\"logs\":[\"pi session: /tmp/a.jsonl\"],\"tools\":[{\"toolCallId\":\"tool-a\",\"name\":\"bash\",\"status\":\"succeeded\"}]"
        ), to: viewModel)
        apply(snapshot(
            sessionID: "session-b",
            title: "Unrelated",
            status: .running,
            revision: 9,
            archived: false,
            extraProjectionFields: ",\"finalAnswer\":\"Unrelated answer\",\"logs\":[\"pi session: /tmp/b.jsonl\"],\"tools\":[{\"toolCallId\":\"tool-b\",\"name\":\"read\",\"status\":\"succeeded\"}]"
        ), to: viewModel)
        let addressed = storage.registry.sessionStore(sessionID: "session-a")
        let unrelated = storage.registry.sessionStore(sessionID: "session-b")
        let addressedLogStore = addressed.logStore
        let addressedToolStore = addressed.toolStore

        func expectStoresRemainIntact() {
            #expect(addressed === storage.registry.sessionStore(sessionID: "session-a"))
            #expect(addressed.logStore === addressedLogStore)
            #expect(addressed.toolStore === addressedToolStore)
            #expect(addressed.metaStore.metadataState.loadedValue?.revision == 7)
            #expect(addressed.materializedAgentSessionSummary()?.finalAnswer == "Archived answer")
            #expect(addressed.logStore.logsState.loadedValue == ["pi session: /tmp/a.jsonl"])
            #expect(addressed.toolStore.toolsState.loadedValue?.map(\.toolCallId) == ["tool-a"])
            #expect(unrelated === storage.registry.sessionStore(sessionID: "session-b"))
            #expect(unrelated.metaStore.metadataState.loadedValue?.revision == 9)
            #expect(unrelated.materializedAgentSessionSummary()?.finalAnswer == "Unrelated answer")
            #expect(unrelated.logStore.logsState.loadedValue == ["pi session: /tmp/b.jsonl"])
            #expect(unrelated.toolStore.toolsState.loadedValue?.map(\.toolCallId) == ["tool-b"])
        }

        viewModel.archive(sessionID: "session-a")
        await waitUntil { client.sentCommands.filter { $0.type == .setSessionArchived }.count == 1 }
        #expect(viewModel.archivedSessions.map(\.id) == ["session-a"])
        expectStoresRemainIntact()

        viewModel.unarchive(sessionID: "session-a")
        await waitUntil { client.sentCommands.filter { $0.type == .setSessionArchived }.count == 2 }
        #expect(viewModel.sessions.map(\.id) == ["session-a", "session-b"])
        expectStoresRemainIntact()

        viewModel.archive(sessionID: "session-a")
        await waitUntil { client.sentCommands.filter { $0.type == .setSessionArchived }.count == 3 }
        let rejectedCommand = try #require(client.sentCommands.last { $0.type == .setSessionArchived })
        viewModel.apply(.protocolEvent(PickyEventEnvelope(
            id: "archive-rejected",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionReplayFixtures.terminalDate,
            event: .error(PickyErrorEvent(code: "bad_message", message: "Cannot archive", commandId: rejectedCommand.id))
        )))

        #expect(viewModel.pendingArchiveIntentBySessionID.isEmpty)
        #expect(archiveStore.manuallyArchivedSessionIDs.isEmpty)
        #expect(storage.registry.activeSessionIDs == ["session-a", "session-b"])
        #expect(viewModel.archivedSessions.isEmpty)
        expectStoresRemainIntact()
    }

    @Test func archivedUncertainWorkCanBeExplicitlyDeletedWithoutRuntimeReleaseApproval() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = V2ArchiveStore()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archiveStore)
        let cycle = #","agentCycle":{"cycleId":"cycle","runtimeInstanceId":"runtime","phase":"idle","controlGeneration":1}"#
        let uncertain = #","asyncWorkSummary":{"tracking":"reconciling","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":1,"attentionCount":0,"workRevision":1,"canReleaseRuntime":false}"#
        apply(snapshot(sessionID: "retained", title: "Retained", status: .completed, revision: 1,
                       archived: true, extraProjectionFields: cycle + uncertain), to: viewModel)
        let store = storage.registry.sessionStore(sessionID: "retained")
        #expect(store.metaStore.metadataState.loadedValue?.isSafeToReleaseArchivedRuntime == false)
        viewModel.deleteArchivedSession(sessionID: "retained")
        await waitUntil { storage.registry.archivedSessionIDs.isEmpty }
        #expect(client.sentCommands.filter { $0.type == .deleteSession }.map(\.sessionId) == ["retained"])
        #expect(archiveStore.manuallyArchivedSessionIDs.isEmpty)
    }

    @Test func idleTrackedWaitingArchiveDeletesOnlyAfterAcknowledgement() async throws {
        let client = FakePickyAgentClient()
        let storage = PickyRegistrySessionProjectionStorage()
        let archive = V2ArchiveStore()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archive)
        let summary = #","asyncWorkSummary":{"tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"workRevision":1,"canReleaseRuntime":true}"#
        apply(snapshot(sessionID: "idle", title: "Idle", status: .waiting_for_input, revision: 1,
                       archived: true, extraProjectionFields: summary), to: viewModel)
        let store = storage.registry.sessionStore(sessionID: "idle")
        #expect(store.metaStore.metadataState.loadedValue?.isSafeToReleaseArchivedRuntime == true)
        #expect(viewModel.archivedSessions.first?.isSafeToReleaseArchivedRuntime == true)

        let gate = AsyncStream<Void>.makeStream()
        let progress = ArchiveDeletionProgress()
        client.beforeSend = { command in
            if command.type == .deleteSession {
                await MainActor.run { progress.awaitingACK = true }
                for await _ in gate.stream { break }
            }
        }
        viewModel.deleteArchivedSession(sessionID: "idle")
        await waitUntil { progress.awaitingACK }
        viewModel.deleteArchivedSession(sessionID: "idle")
        // The fake has not returned its authoritative ACK, so neither registry
        // membership nor persisted archive membership may move yet.
        #expect(storage.registry.archivedSessionIDs == ["idle"])
        #expect(archive.archivedSessionIDs == ["idle"])
        gate.continuation.yield(())
        gate.continuation.finish()
        await waitUntil { storage.registry.archivedSessionIDs.isEmpty }
        #expect(client.sentCommands.filter { $0.type == .deleteSession }.map(\.sessionId) == ["idle"])
        #expect(archive.archivedSessionIDs.isEmpty)
        #expect(client.acknowledgementRequirements.last == true)
        #expect(client.acknowledgementTimeouts.last == 30)
    }

    @Test func restoreDuringArchivedDeletionACKKeepsRestoredPickle() async throws {
        let client = FakePickyAgentClient()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: V2ArchiveStore())
        apply(snapshot(sessionID: "restored", title: "Restored", status: .completed, revision: 1,
                       archived: true), to: viewModel)
        let gate = AsyncStream<Void>.makeStream()
        let progress = ArchiveDeletionProgress()
        client.beforeSend = { command in
            if command.type == .deleteSession {
                await MainActor.run { progress.awaitingACK = true }
                for await _ in gate.stream { break }
            }
        }
        viewModel.deleteArchivedSession(sessionID: "restored")
        await waitUntil { progress.awaitingACK }
        viewModel.unarchive(sessionID: "restored")
        #expect(storage.registry.activeSessionIDs == ["restored"])
        gate.continuation.yield(())
        gate.continuation.finish()
        await waitUntil { client.sentCommands.contains { $0.type == .deleteSession } }
        #expect(storage.registry.activeSessionIDs == ["restored"])
        #expect(client.sentCommands.filter { $0.type == .deleteSession }.map(\.sessionId) == ["restored"])
    }

    @MainActor private final class ArchiveDeletionProgress {
        var awaitingACK = false
    }

    /// The owner takes 1.5 to 2 seconds to confirm a restore (child start, Pi resume). The card must not wait for it, and
    /// the archived snapshot the restarted child sends first must not move it back.
    @Test func trackedRestoreShowsTheCardBeforeTheOwnerConfirms() async throws {
        let client = FakePickyAgentClient()
        let control = HeldRestoreControl()
        client.asyncControl = control
        let storage = PickyRegistrySessionProjectionStorage()
        let archive = V2ArchiveStore()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archive)
        let cycle = #","agentCycle":{"cycleId":"cycle","runtimeInstanceId":"runtime","phase":"idle","controlGeneration":1}"#
        apply(snapshot(sessionID: "tracked", title: "Tracked", status: .completed, revision: 1,
                       archived: true, extraProjectionFields: cycle), to: viewModel)
        #expect(storage.registry.archivedSessionIDs == ["tracked"])

        viewModel.unarchive(sessionID: "tracked")
        #expect(storage.registry.activeSessionIDs == ["tracked"])
        #expect(storage.registry.archivedSessionIDs.isEmpty)
        await waitUntil { control.pendingRestore != nil }

        apply(snapshot(sessionID: "tracked", title: "Tracked", status: .completed, revision: 2,
                       archived: true, extraProjectionFields: cycle), to: viewModel)
        #expect(storage.registry.activeSessionIDs == ["tracked"])

        control.finishRestore(with: nil)
        await waitUntil { viewModel.pendingArchiveIntentBySessionID.isEmpty }
        #expect(storage.registry.activeSessionIDs == ["tracked"])
        #expect(archive.manuallyArchivedSessionIDs.isEmpty)
    }

    @Test func failedTrackedRestoreReturnsTheCardToTheArchive() async throws {
        let client = FakePickyAgentClient()
        let control = HeldRestoreControl()
        client.asyncControl = control
        let storage = PickyRegistrySessionProjectionStorage()
        let archive = V2ArchiveStore()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archive)
        let cycle = #","agentCycle":{"cycleId":"cycle","runtimeInstanceId":"runtime","phase":"idle","controlGeneration":1}"#
        apply(snapshot(sessionID: "tracked", title: "Tracked", status: .completed, revision: 1,
                       archived: true, extraProjectionFields: cycle), to: viewModel)

        viewModel.unarchive(sessionID: "tracked")
        #expect(storage.registry.activeSessionIDs == ["tracked"])
        await waitUntil { control.pendingRestore != nil }

        control.finishRestore(with: PickyAsyncControlError.outcome(.stale, reason: "owner changed"))
        await waitUntil { storage.registry.archivedSessionIDs == ["tracked"] }
        #expect(storage.registry.activeSessionIDs.isEmpty)
        #expect(archive.manuallyArchivedSessionIDs == ["tracked"])
        #expect(viewModel.pendingArchiveIntentBySessionID.isEmpty)
    }

    /// Holds `restoreAsyncSession` until the test answers it, as the owner does while it resumes the Pickle.
    @MainActor private final class HeldRestoreControl: PickyAsyncTaskControlling {
        private(set) var pendingRestore: CheckedContinuation<Void, Error>?

        func finishRestore(with error: Error?) {
            let restore = pendingRestore
            pendingRestore = nil
            if let error { restore?.resume(throwing: error) } else { restore?.resume() }
        }

        func restoreAsyncSession(sessionID: String) async throws {
            try await withCheckedThrowingContinuation { pendingRestore = $0 }
        }
        func invalidateAsyncArchiveIntent(sessionID: String) {}
        func discardRetainedArchiveState(sessionID: String, sessionRemoved: Bool) {}
        func beginDeletion(sessionID: String) {}
        func endDeletion(sessionID: String) {}
        func asyncControlContext(sessionID: String) async throws -> PickyAsyncControlContext { throw PickyAsyncControlError.unsupported }
        func executeAsyncControl(_ command: PickyAsyncTaskCommand) async throws -> PickyAsyncTaskCommandResult { throw PickyAsyncControlError.unsupported }
        func stopAsyncWork(sessionID: String) async throws -> PickyAsyncTaskCommandResult? { nil }
        func archiveAsyncSession(sessionID: String, mode: PickyAsyncTaskCommand.ArchiveMode?) async throws { throw PickyAsyncControlError.unsupported }
        func releaseArchivedAsyncSession(sessionID: String) async throws -> Bool { false }
    }

    @Test func archivedWaitingWorkWithUnknownSummaryCanBeExplicitlyDeleted() async throws {
        let client = FakePickyAgentClient()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage)
        let summaries: [(String, String)] = [
            ("running", #""tracking":"ready","activeRootCount":1,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"canReleaseRuntime":false"#),
            ("pending", #""tracking":"ready","activeRootCount":0,"pendingCompletionCount":1,"uncertainExecutionCount":0,"attentionCount":0,"canReleaseRuntime":false"#),
            ("unknown", #""tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":1,"attentionCount":0,"canReleaseRuntime":false"#),
            ("unsupported", #""tracking":"unsupported","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"canReleaseRuntime":true"#),
            ("not-releaseable", #""tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"canReleaseRuntime":false"#),
            ("attention", #""tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":1,"canReleaseRuntime":true"#)
        ]
        for (id, fields) in summaries {
            apply(snapshot(sessionID: id, title: id, status: .waiting_for_input, revision: 1,
                           archived: true, extraProjectionFields: #", "asyncWorkSummary":{\#(fields),"workRevision":1}"#), to: viewModel)
            #expect(storage.registry.sessionStore(sessionID: id).metaStore.metadataState.loadedValue?.isSafeToReleaseArchivedRuntime == false)
        }
        apply(snapshot(sessionID: "legacy", title: "Legacy", status: .waiting_for_input, revision: 1,
                       archived: true), to: viewModel)
        let apparentlyEmpty = #","asyncWorkSummary":{"tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"workRevision":1,"canReleaseRuntime":true}"#
        apply(snapshot(sessionID: "responding", title: "Responding", status: .running, revision: 1,
                       archived: true, extraProjectionFields: apparentlyEmpty), to: viewModel)
        let cycle = #","agentCycle":{"cycleId":"cycle","runtimeInstanceId":"runtime","phase":"responding","controlGeneration":1}"#
        apply(snapshot(sessionID: "cycle-active", title: "Cycle active", status: .waiting_for_input, revision: 1,
                       archived: true, extraProjectionFields: apparentlyEmpty + cycle), to: viewModel)
        let ids = Set(summaries.map(\.0) + ["legacy", "responding", "cycle-active"])
        viewModel.deleteAllArchivedSessions()
        await waitUntil { storage.registry.archivedSessionIDs.isEmpty }
        #expect(Set(client.sentCommands.filter { $0.type == .deleteSession }.compactMap(\.sessionId)) == ids)
    }

    @Test func bulkArchiveDeleteRequestsEveryArchivedRow() async throws {
        let client = FakePickyAgentClient()
        let storage = PickyRegistrySessionProjectionStorage()
        let archive = V2ArchiveStore()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archive)
        let ready = #","asyncWorkSummary":{"tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"workRevision":1,"canReleaseRuntime":true}"#
        let active = #","asyncWorkSummary":{"tracking":"ready","activeRootCount":1,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"workRevision":1,"canReleaseRuntime":false}"#
        apply(snapshot(sessionID: "idle", title: "Idle", status: .waiting_for_input, revision: 1,
                       archived: true, extraProjectionFields: ready), to: viewModel)
        apply(snapshot(sessionID: "working", title: "Working", status: .running, revision: 1,
                       archived: true, extraProjectionFields: active), to: viewModel)
        apply(snapshot(sessionID: "unarchived", title: "Unarchived", status: .running, revision: 1,
                       archived: false, extraProjectionFields: active), to: viewModel)
        viewModel.deleteAllArchivedSessions()
        await waitUntil { storage.registry.archivedSessionIDs.isEmpty }
        #expect(archive.archivedSessionIDs.isEmpty)
        #expect(storage.registry.activeSessionIDs == ["unarchived"])
        #expect(Set(client.sentCommands.filter { $0.type == .deleteSession }.compactMap(\.sessionId)) == ["idle", "working"])
    }

    @Test func bulkDeleteIncludesArchivedRegistryIDsWhoseCardsAreStillLoading() async throws {
        let client = FakePickyAgentClient()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: V2ArchiveStore())
        apply(snapshot(sessionID: "loaded", title: "Loaded", status: .completed, revision: 1,
                       archived: true), to: viewModel)
        storage.registry.replaceMembership(active: [], archived: ["loaded", "unloaded"])
        #expect(viewModel.archivedSessions.map(\.id) == ["loaded"])
        viewModel.deleteAllArchivedSessions()
        await waitUntil { storage.registry.archivedSessionIDs.isEmpty }
        #expect(Set(client.sentCommands.filter { $0.type == .deleteSession }.compactMap(\.sessionId)) == ["loaded", "unloaded"])
    }

    @Test func rejectedTrackedArchiveDeleteKeepsRowAndSurfacesFailure() async {
        let client = FakePickyAgentClient()
        let storage = PickyRegistrySessionProjectionStorage()
        let archive = V2ArchiveStore()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archive)
        let summary = #","asyncWorkSummary":{"tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"workRevision":1,"canReleaseRuntime":true}"#
        apply(snapshot(sessionID: "idle", title: "Idle", status: .waiting_for_input, revision: 1,
                       archived: true, extraProjectionFields: summary), to: viewModel)
        client.sendAwaitingErrorResult = PickyErrorEvent(code: "cleanup_failed", message: "Could not settle work", commandId: nil)
        var failure: String?
        viewModel.deleteArchivedSession(sessionID: "idle") { failure = $0.localizedDescription }
        await waitUntil { failure != nil }
        #expect(storage.registry.archivedSessionIDs == ["idle"])
        #expect(archive.archivedSessionIDs == ["idle"])
        #expect(viewModel.lastError?.contains("Could not settle work") == true)
        #expect(failure?.contains("Could not settle work") == true)
        #expect(client.acknowledgementRequirements.last == true)
    }

    @Test func correlatedRecoverySnapshotResolvesConflictingPendingArchiveIntent() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = V2ArchiveStore()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archiveStore)
        apply(snapshot(sessionID: "session-a", title: "Archive", status: .completed, revision: 1, archived: false), to: viewModel)

        viewModel.archive(sessionID: "session-a")
        await waitUntil { client.sentCommands.contains { $0.type == .setSessionArchived } }
        apply(transaction(sessionID: "session-a", baseRevision: 3, revision: 4, mutations: "[{\"type\":\"metaPatch\",\"patch\":{\"title\":\"Buffered\"}}]"), to: viewModel)
        await waitUntil { client.sentCommands.contains { $0.type == .getSessionProjectionSnapshot } }
        let request = try #require(client.sentCommands.last { $0.type == .getSessionProjectionSnapshot })

        apply(snapshot(sessionID: "session-a", title: "Recovered active", status: .completed, revision: 3, requestID: request.requestId, archived: false), to: viewModel)

        #expect(viewModel.pendingArchiveIntentBySessionID.isEmpty)
        #expect(archiveStore.manuallyArchivedSessionIDs.isEmpty)
        #expect(storage.registry.activeSessionIDs == ["session-a"])
        #expect(storage.registry.archivedSessionIDs.isEmpty)

        apply(transaction(sessionID: "session-a", baseRevision: 4, revision: 5, mutations: "[{\"type\":\"metaPatch\",\"patch\":{\"archived\":true}}]"), to: viewModel)

        #expect(storage.registry.activeSessionIDs.isEmpty)
        #expect(storage.registry.archivedSessionIDs == ["session-a"])
        #expect(viewModel.archivedSessions.map(\.id) == ["session-a"])
    }

    @Test func failedArchiveSendRestoresActiveV2Membership() async throws {
        let client = FakePickyAgentClient()
        client.shouldThrowOnSend = true
        let archiveStore = V2ArchiveStore()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archiveStore)
        apply(snapshot(sessionID: "session-a", title: "Archive", status: .completed, revision: 1, archived: false), to: viewModel)

        viewModel.archive(sessionID: "session-a")
        await waitUntil { viewModel.pendingArchiveIntentBySessionID.isEmpty }

        #expect(archiveStore.manuallyArchivedSessionIDs.isEmpty)
        #expect(storage.registry.activeSessionIDs == ["session-a"])
        #expect(viewModel.sessions.map(\.id) == ["session-a"])
        #expect(viewModel.archivedSessions.isEmpty)
    }

    @Test func pendingOptimisticArchiveSurvivesStaleBootstrapSnapshot() {
        let archiveStore = V2ArchiveStore()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(
            client: FakePickyAgentClient(),
            storage: storage,
            archiveStore: archiveStore
        )
        apply(snapshot(sessionID: "session-a", title: "Active", status: .completed, revision: 1, archived: false), to: viewModel)

        viewModel.archive(sessionID: "session-a")
        // No request ID marks this as a regular bootstrap. It arrives before
        // the optimistic archive command has been confirmed.
        apply(snapshot(sessionID: "session-a", title: "Stale", status: .completed, revision: 2, archived: false), to: viewModel)

        #expect(archiveStore.manuallyArchivedSessionIDs == ["session-a"])
        #expect(storage.registry.activeSessionIDs.isEmpty)
        #expect(storage.registry.archivedSessionIDs == ["session-a"])
        #expect(viewModel.sessions.isEmpty)
        #expect(viewModel.archivedSessions.map(\.id) == ["session-a"])
    }

    @Test func archivesOnlyThisAppRemembersAreHandedToTheDaemonAfterBootstrap() async {
        let client = FakePickyAgentClient()
        let archiveStore = V2ArchiveStore()
        archiveStore.manuallyArchivedSessionIDs = ["app-only", "recorded", "restored", "absent"]
        let viewModel = makeViewModel(client: client, storage: PickyRegistrySessionProjectionStorage(), archiveStore: archiveStore)
        apply(snapshot(sessionID: "active", title: "Active", status: .running, revision: 1), to: viewModel)
        apply(snapshot(sessionID: "app-only", title: "App only", status: .completed, revision: 1), to: viewModel)
        apply(snapshot(sessionID: "recorded", title: "Recorded", status: .completed, revision: 1, archived: true), to: viewModel)
        apply(snapshot(sessionID: "restored", title: "Restored on the phone", status: .completed, revision: 1, archived: false), to: viewModel)
        // Membership is authoritative only once the bootstrap is complete.
        #expect(client.sentCommands.isEmpty)

        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        await waitUntil { !client.sentCommands.isEmpty }

        #expect(client.sentCommands.map(\.type) == [.adoptSessionArchive])
        #expect(client.sentCommands.map(\.sessionId) == ["app-only"])
        // Restored while the app was closed: the Mac follows instead of archiving it again.
        #expect(Set(viewModel.sessions.map(\.id)) == ["active", "restored"])
        #expect(archiveStore.manuallyArchivedSessionIDs == ["app-only", "recorded", "absent"])
    }

    @Test func refusedArchiveHandoverKeepsTheCardArchivedAndIsAskedAgainOnTheNextConnection() async throws {
        let client = FakePickyAgentClient()
        let archiveStore = V2ArchiveStore()
        archiveStore.manuallyArchivedSessionIDs = ["app-only"]
        let viewModel = makeViewModel(client: client, storage: PickyRegistrySessionProjectionStorage(), archiveStore: archiveStore)
        let connect = { (revision: Int) in
            self.apply(self.snapshot(sessionID: "app-only", title: "App only", status: .completed, revision: revision), to: viewModel)
            viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        }
        client.shouldThrowOnSend = true
        connect(1)
        for _ in 0..<20 { await Task.yield() }
        #expect(viewModel.archivedSessions.map(\.id) == ["app-only"])

        client.shouldThrowOnSend = false
        connect(2)
        await waitUntil { client.sentCommands.count == 1 }
        let refusedID = try #require(client.sentCommands.first?.id)
        let refusal = #"{"id":"refused","protocolVersion":"\#(pickyAgentProtocolVersion)","timestamp":"2026-08-25T00:00:00.000Z","type":"error","code":"command_failed","message":"Refused","commandId":"\#(refusedID)"}"#
        viewModel.apply(.protocolEvent(try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(refusal.utf8))))

        #expect(viewModel.archivedSessions.map(\.id) == ["app-only"])
        #expect(viewModel.sessions.isEmpty)
        #expect(archiveStore.manuallyArchivedSessionIDs == ["app-only"])
        #expect(viewModel.lastError == nil)

        connect(3)
        await waitUntil { client.sentCommands.count == 2 }
        #expect(client.sentCommands.map(\.type) == [.adoptSessionArchive, .adoptSessionArchive])

        // Recorded now, so the connection after that has nothing to hand over.
        apply(transaction(sessionID: "app-only", baseRevision: 3, revision: 4, mutations: "[{\"type\":\"metaPatch\",\"patch\":{\"archived\":true}}]"), to: viewModel)
        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        for _ in 0..<20 { await Task.yield() }
        #expect(client.sentCommands.count == 2)
        #expect(viewModel.archivedSessions.map(\.id) == ["app-only"])
    }

    @Test func aPendingRestoreIsNotOverriddenByAnArchiveHandover() async {
        let client = FakePickyAgentClient()
        let archiveStore = V2ArchiveStore()
        archiveStore.manuallyArchivedSessionIDs = ["app-only"]
        let viewModel = makeViewModel(client: client, storage: PickyRegistrySessionProjectionStorage(), archiveStore: archiveStore)
        apply(snapshot(sessionID: "app-only", title: "App only", status: .completed, revision: 1), to: viewModel)
        viewModel.unarchive(sessionID: "app-only")

        viewModel.apply(.sessionProjectionBootstrapCompletion(removedSessionIDs: []))
        await waitUntil { !client.sentCommands.isEmpty }
        for _ in 0..<20 { await Task.yield() }

        #expect(client.sentCommands.map(\.type) == [.setSessionArchived])
        #expect(viewModel.sessions.map(\.id) == ["app-only"])
    }

    @Test func archiveIntentPolicyFollowsTheDaemonRecordUnlessALocalIntentIsPending() {
        #expect(PickySessionProjectionArchiveIntentPolicy.snapshotUpdate(
            archived: false,
            origin: .recovery,
            pendingLocalIntent: nil,
            locallyArchived: true
        ) == .set(false))
        #expect(PickySessionProjectionArchiveIntentPolicy.snapshotUpdate(
            archived: false,
            origin: .bootstrap,
            pendingLocalIntent: nil,
            locallyArchived: true
        ) == .set(false))
        #expect(PickySessionProjectionArchiveIntentPolicy.snapshotUpdate(
            archived: nil,
            origin: .bootstrap,
            pendingLocalIntent: nil,
            locallyArchived: true
        ) == .preserve)
        #expect(PickySessionProjectionArchiveIntentPolicy.snapshotUpdate(
            archived: true,
            origin: .bootstrap,
            pendingLocalIntent: true,
            locallyArchived: true
        ) == .setAndResolvePending(true))
        #expect(PickySessionProjectionArchiveIntentPolicy.snapshotUpdate(
            archived: false,
            origin: .recovery,
            pendingLocalIntent: true,
            locallyArchived: true
        ) == .setAndResolvePending(false))
        #expect(PickySessionProjectionArchiveIntentPolicy.transactionUpdate(
            archived: true,
            pendingLocalIntent: true
        ) == .setAndResolvePending(true))
    }

    @Test func bootstrapSnapshotHydratesPresentationFromAuthoritativeFields() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        let incoming = snapshot(
            sessionID: "session-a",
            title: "Hydrated",
            status: .running,
            revision: 1,
            extraProjectionFields: ",\"logs\":[\"steer: Resume the investigation\",\"pi session: /tmp/pi-session.jsonl\",\"Latest output\"],\"tools\":[],\"lastRequest\":{\"source\":\"steer\",\"text\":\"Resume the investigation\"}"
        )
        apply(incoming, to: viewModel)

        let card = try #require(viewModel.sessions.first)
        #expect(card.logPreview == "Latest output")
        #expect(card.lastRequestText == "Resume the investigation")
        #expect(card.piSessionFilePath == "/tmp/pi-session.jsonl")
    }

    @Test func metaPatchLastRequestUpdatesTheCardWithoutParsingLogs() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(sessionID: "session-a", title: "Typed", status: .running, revision: 1), to: viewModel)

        apply(transaction(
            sessionID: "session-a",
            baseRevision: 1,
            revision: 2,
            mutations: #"[{"type":"logAppend","line":"steer: log copy must not be parsed"},{"type":"metaPatch","patch":{"lastRequest":{"source":"followUp","text":"Typed follow-up"}}}]"#
        ), to: viewModel)

        let card = try #require(viewModel.sessions.first)
        #expect(card.lastRequestText == "Typed follow-up")
        #expect(card.lastRequestAt != nil)
        #expect(card.logPreview == "steer: log copy must not be parsed")
    }

    @Test func clearingLastRequestClearsPresentationAndSurvivesRecovery() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(sessionID: "session-a", title: "Typed", status: .running, revision: 1), to: viewModel)
        apply(transaction(
            sessionID: "session-a",
            baseRevision: 1,
            revision: 2,
            mutations: #"[{"type":"metaPatch","patch":{"lastRequest":{"source":"steer","text":"Old request"}}}]"#
        ), to: viewModel)
        let before = try #require(viewModel.sessions.first)
        #expect(before.lastRequestText == "Old request")
        #expect(before.lastRequestAt != nil)

        apply(transaction(
            sessionID: "session-a",
            baseRevision: 2,
            revision: 3,
            mutations: #"[{"type":"metaPatch","patch":{"lastRequest":null}}]"#
        ), to: viewModel)

        let store = storage.registry.sessionStore(sessionID: "session-a")
        #expect(store.metaStore.metadataState.loadedValue?.lastRequest == nil)
        #expect(store.materializedAgentSessionSummary()?.lastRequest == nil)
        #expect(viewModel.sessions.first?.lastRequestText == nil)
        #expect(viewModel.sessions.first?.lastRequestAt == nil)

        apply(snapshot(
            sessionID: "session-a", title: "Recovered", status: .running, revision: 3,
            extraProjectionFields: #", "logs":["steer: Old request"]"#
        ), to: viewModel)
        #expect(viewModel.sessions.first?.title == "Recovered")
        #expect(viewModel.sessions.first?.lastRequestText == nil)
        #expect(viewModel.sessions.first?.lastRequestAt == nil)
    }

    @Test func absentLastRequestPatchPreservesRequestAndTimestamp() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(sessionID: "session-a", title: "Typed", status: .running, revision: 1), to: viewModel)
        apply(transaction(
            sessionID: "session-a", baseRevision: 1, revision: 2,
            mutations: #"[{"type":"metaPatch","patch":{"lastRequest":{"source":"followUp","text":"Keep request"}}}]"#
        ), to: viewModel)
        let timestamp = try #require(viewModel.sessions.first?.lastRequestAt)

        apply(transaction(
            sessionID: "session-a", baseRevision: 2, revision: 3,
            mutations: #"[{"type":"metaPatch","patch":{"title":"Renamed"}}]"#
        ), to: viewModel)

        #expect(viewModel.sessions.first?.lastRequestText == "Keep request")
        #expect(viewModel.sessions.first?.lastRequestAt == timestamp)
        #expect(storage.registry.sessionStore(sessionID: "session-a").materializedAgentSessionSummary()?.lastRequest?.source == .followUp)
    }

    @Test func migratedLastRequestFromBootstrapCanRetryRuntimeRace() async throws {
        let client = FakePickyAgentClient()
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: client, storage: storage)
        apply(snapshot(
            sessionID: "session-a", title: "Migrated", status: .failed, revision: 1,
            extraProjectionFields: #", "logs":["follow-up: Retry the original request"],"lastRequest":{"source":"followUp","text":"Retry the original request"}"#
        ), to: viewModel)
        #expect(viewModel.sessions.first?.lastRequestText == "Retry the original request")

        try await viewModel.retryAfterRuntimeRace(sessionID: "session-a")

        let command = try #require(client.sentCommands.last { $0.type == .steer })
        #expect(command.sessionId == "session-a")
        #expect(command.text == "Retry the original request")
    }

    @Test func cardRoundTripPreservesTypedLastRequestSourceWhenTextIsUnchanged() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(
            sessionID: "session-a",
            title: "Typed",
            status: .running,
            revision: 1,
            extraProjectionFields: #","lastRequest":{"source":"steer","text":"Keep me"}"#
        ), to: viewModel)

        let store = storage.registry.sessionStore(sessionID: "session-a")
        let card = try #require(store.materializedSessionCard())
        store.replace(card: card)

        #expect(store.materializedAgentSessionSummary()?.lastRequest?.source == .steer)
    }

    @Test func replacementTransactionClearsEverySessionResetCollectionAndPresentation() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(
            sessionID: "session-a",
            title: "Before reset",
            status: .completed,
            revision: 1,
            extraProjectionFields: #","piSessionFilePath":"/tmp/old.jsonl","lastSummary":"Completed","finalAnswer":"Old answer""# +
                #","lastRequest":{"source":"followUp","text":"Old request"}"# +
                #","logs":["follow-up: Old request","pi session: /tmp/old.jsonl"]"# +
                #","tools":[{"toolCallId":"tool-old","name":"bash","status":"succeeded"}]"# +
                #","todoState":{"tasks":[{"id":"todo-old","content":"Old task","status":"pending"}],"updatedAt":"2026-08-25T00:00:00.000Z"}"# +
                #","subagentRuns":[{"runId":1,"agent":"worker","task":"Old task","status":"done"}]"# +
                #","artifacts":[{"id":"artifact-old","kind":"report","title":"Old report","updatedAt":"2026-08-25T00:00:00.000Z"}]"# +
                #","changedFiles":[{"path":"old.swift","status":"modified"}]"# +
                #","messages":[{"id":"message-old","kind":"user_text","createdAt":"2026-08-25T00:00:00.000Z","text":"Old request"}]"# +
                #","queuedSteers":[{"id":"steer-old","text":"Old steer","enqueuedAt":"2026-08-25T00:00:00.000Z"}]"# +
                #","queuedFollowUps":[{"id":"followup-old","text":"Old follow-up","enqueuedAt":"2026-08-25T00:00:00.000Z"}]"# +
                #","activitySummary":{"read":1,"bash":1,"edit":0,"write":0,"thinking":0,"other":0}"#
        ), to: viewModel)
        #expect(viewModel.sessions.first?.lastRequestText == "Old request")

        apply(transaction(
            sessionID: "session-a",
            baseRevision: 1,
            revision: 2,
            mutations: #"[{"type":"metaPatch","patch":{"status":"waiting_for_input","piSessionFilePath":"/tmp/new.jsonl","lastSummary":"Ready for instructions","lastRequest":null}},{"type":"logsSet","logs":[]},{"type":"messageRemove","messageId":"message-old"},{"type":"toolsSet","tools":[]},{"type":"todoSet","todoState":null},{"type":"subagentRunsSet","runs":[]},{"type":"artifactsSet","artifacts":[]},{"type":"changedFilesSet","changedFiles":[]},{"type":"queueSet","queuedSteers":[],"queuedFollowUps":[],"steeringMode":"one-at-a-time","followUpMode":"one-at-a-time"},{"type":"activitySet","activitySummary":{"read":0,"bash":0,"edit":0,"write":0,"thinking":0,"other":0}},{"type":"finalAnswerSet","finalAnswer":null}]"#
        ), to: viewModel)

        let store = storage.registry.sessionStore(sessionID: "session-a")
        let session = try #require(store.materializedAgentSessionSummary())
        let card = try #require(viewModel.sessions.first)
        #expect(session.logs.isEmpty)
        #expect(session.tools.isEmpty)
        #expect(session.artifacts.isEmpty)
        #expect(session.changedFiles.isEmpty)
        #expect(card.messages.isEmpty)
        #expect(session.todoState == nil)
        #expect(session.subagentRuns.isEmpty)
        #expect(session.queuedSteers.isEmpty)
        #expect(session.queuedFollowUps.isEmpty)
        #expect(session.activitySummary == .zero)
        #expect(session.finalAnswer == nil)
        #expect(session.lastRequest == nil)
        #expect(card.logPreview.isEmpty)
        #expect(card.lastRequestText == nil)
        #expect(card.lastRequestAt == nil)
        #expect(card.piSessionFilePath == "/tmp/new.jsonl")
    }

    @Test func replacementTransactionClearsTerminalSyncOutcome() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(sessionID: "session-a", title: "Before reset", status: .completed, revision: 1), to: viewModel)
        viewModel.apply(.protocolEvent(PickyEventEnvelope(
            id: "terminal-sync-outcome",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionReplayFixtures.terminalDate,
            event: .terminalSessionSyncOutcome(terminalSyncOutcome(sessionID: "session-a", importedMessageCount: 2))
        )))

        apply(transaction(
            sessionID: "session-a",
            baseRevision: 1,
            revision: 2,
            mutations: "[{\"type\":\"logsSet\",\"logs\":[]},{\"type\":\"toolsSet\",\"tools\":[]},{\"type\":\"artifactsSet\",\"artifacts\":[]}]"
        ), to: viewModel)

        #expect(viewModel.sessions.first?.lastTerminalSyncOutcome == nil)
    }

    /// The app cannot tell "writing a reply" from "thinking" on its own. The
    /// daemon's live signal has no projection owner, so it has to reach the
    /// rendered presence line without a revision and survive a later
    /// projection transaction that rebuilds the card.
    @Test func replyWritingSignalReachesTheRenderedPresenceLine() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(sessionID: "session-a", title: "Writing", status: .running, revision: 1), to: viewModel)
        // An older daemon never sends the signal at all.
        #expect(try #require(viewModel.sessions.first).isWritingReply == false)

        applyReplyWriting(sessionID: "session-a", writing: true, to: viewModel)
        let writing = try #require(viewModel.sessions.first)
        #expect(writing.isWritingReply)
        #expect(PickyConversationPresencePresentation.make(
            isRunning: writing.status == .running, isWaitingForInput: false, activeTool: nil,
            isWritingReply: writing.isWritingReply, startedAt: nil
        )?.phase == .writing)

        // A daemon patch for other metadata must not drop the live signal.
        apply(transaction(sessionID: "session-a", baseRevision: 1, revision: 2, mutations: #"[{"type":"metaPatch","patch":{"lastSummary":"Still writing"}}]"#), to: viewModel)
        #expect(try #require(viewModel.sessions.first).isWritingReply)

        applyReplyWriting(sessionID: "session-a", writing: false, to: viewModel)
        let cleared = try #require(viewModel.sessions.first)
        #expect(cleared.isWritingReply == false)
        #expect(PickyConversationPresencePresentation.make(
            isRunning: cleared.status == .running, isWaitingForInput: false, activeTool: nil,
            isWritingReply: cleared.isWritingReply, startedAt: nil
        )?.phase == .thinking)
    }

    /// A long `write` or `edit` spends most of its step streaming arguments
    /// before the tool runs. The daemon's live signal has to reach the rendered
    /// presence line, survive a projection rebuild, and hand over to the tool step
    /// once the tool starts.
    @Test func toolCallPreparingSignalReachesTheRenderedPresenceLine() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(sessionID: "session-a", title: "Preparing", status: .running, revision: 1), to: viewModel)
        #expect(try #require(viewModel.sessions.first).isPreparingToolCall == false)
        func phase(_ card: PickySessionCard, activeTool: PickyToolActivity? = nil) -> PickyConversationPresencePresentation.Phase? {
            PickyConversationPresencePresentation.make(
                isRunning: card.status == .running, isWaitingForInput: false, activeTool: activeTool,
                isWritingReply: card.isWritingReply,
                isPreparingToolCall: card.isPreparingToolCall, startedAt: nil
            )?.phase
        }

        // The preamble hands over to tool-call preparation.
        applyReplyWriting(sessionID: "session-a", writing: true, to: viewModel)
        applyReplyWriting(sessionID: "session-a", writing: false, to: viewModel)
        applyToolCallPreparing(sessionID: "session-a", preparing: true, to: viewModel)
        #expect(phase(try #require(viewModel.sessions.first)) == .preparing)

        apply(transaction(sessionID: "session-a", baseRevision: 1, revision: 2, mutations: #"[{"type":"metaPatch","patch":{"lastSummary":"Still preparing"}}]"#), to: viewModel)
        let rebuilt = try #require(viewModel.sessions.first)
        #expect(rebuilt.isPreparingToolCall)
        // A running tool outranks preparation.
        let write = PickyToolActivity(toolCallId: "w", name: "write", status: "running", argsPreview: nil)
        #expect(phase(rebuilt, activeTool: write) == .writingFile)

        applyToolCallPreparing(sessionID: "session-a", preparing: false, to: viewModel)
        #expect(phase(try #require(viewModel.sessions.first)) == .thinking)
    }

    /// Pi retries a failed model request after a backoff (rate limit, 5xx).
    /// The line must say so with the provider's code and message, keep saying
    /// it across a projection rebuild, and fall back once the daemon clears it.
    @Test func autoRetrySignalShowsTheProviderReasonOnThePresenceLine() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(sessionID: "session-a", title: "Retrying", status: .running, revision: 1), to: viewModel)
        func presence(_ card: PickySessionCard) -> PickyConversationPresencePresentation? {
            PickyConversationPresencePresentation.make(
                isRunning: card.status == .running, isWaitingForInput: false, activeTool: nil,
                isWritingReply: card.isWritingReply,
                isPreparingToolCall: card.isPreparingToolCall, autoRetry: card.autoRetry, startedAt: nil,
                isAgentResponding: true
            )
        }

        applyAutoRetry(sessionID: "session-a", retry: #"{"attempt":6,"maxAttempts":15,"errorCode":"429","errorMessage":"Usage credits are required for fast mode."}"#, to: viewModel)
        let retryingCard = try #require(viewModel.sessions.first)
        let retrying = try #require(presence(retryingCard))
        #expect(retrying.phase == .retrying(attempt: 6, maxAttempts: 15))
        #expect(retrying.detail == "429 · Usage credits are required for fast mode.")

        apply(transaction(sessionID: "session-a", baseRevision: 1, revision: 2, mutations: #"[{"type":"metaPatch","patch":{"lastSummary":"Still retrying"}}]"#), to: viewModel)
        #expect(presence(try #require(viewModel.sessions.first))?.phase == .retrying(attempt: 6, maxAttempts: 15))

        applyAutoRetry(sessionID: "session-a", retry: "null", to: viewModel)
        #expect(presence(try #require(viewModel.sessions.first))?.phase == .thinking)
    }

    /// The daemon says when Pi sends the request again. The line counts down
    /// in whole seconds until then and says it is retrying once it is sent;
    /// the next failed attempt brings a new time and a new countdown.
    @Test func autoRetryCountsDownToTheNextAttempt() throws {
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage())
        apply(snapshot(sessionID: "session-a", title: "Retrying", status: .running, revision: 1), to: viewModel)
        func presence() throws -> PickyConversationPresencePresentation {
            let card = try #require(viewModel.sessions.first)
            return try #require(PickyConversationPresencePresentation.make(
                isRunning: card.status == .running, isWaitingForInput: false, activeTool: nil,
                autoRetry: card.autoRetry, startedAt: nil
            ))
        }
        let retryAt = try #require(ISO8601DateFormatter().date(from: "2030-01-01T00:00:12Z"))

        applyAutoRetry(sessionID: "session-a", retry: #"{"attempt":2,"maxAttempts":5,"errorCode":"429","errorMessage":"Rate limit reached","retryAt":"2030-01-01T00:00:12.000Z"}"#, to: viewModel)
        let waiting = try presence()
        #expect(waiting.title(at: retryAt.addingTimeInterval(-11.4)) == L10n.t("hud.presence.retryingIn", 2, 5, 12))
        #expect(waiting.title(at: retryAt.addingTimeInterval(-0.2)) == L10n.t("hud.presence.retryingIn", 2, 5, 1))
        #expect(waiting.title(at: retryAt) == L10n.t("hud.presence.retrying", 2, 5))
        #expect(waiting.detail == "429 · Rate limit reached")
        // VoiceOver's label is built once, so it does not carry a count that would go stale.
        #expect(waiting.accessibilityTitle == L10n.t("hud.presence.retrying", 2, 5))
        // The view redraws when the count changes and stops at the retry.
        #expect(waiting.retryCountdownDates(after: retryAt.addingTimeInterval(-2.5)) == [-2, -1, 0].map { retryAt.addingTimeInterval(Double($0)) })
        #expect(waiting.retryCountdownDates(after: retryAt).isEmpty)

        applyAutoRetry(sessionID: "session-a", retry: #"{"attempt":3,"maxAttempts":5,"errorMessage":"Rate limit reached","retryAt":"2030-01-01T00:00:20.000Z"}"#, to: viewModel)
        #expect(try presence().title(at: retryAt) == L10n.t("hud.presence.retryingIn", 3, 5, 8))

        // A daemon that predates the field still shows the retry, without a count.
        applyAutoRetry(sessionID: "session-a", retry: #"{"attempt":4,"maxAttempts":5,"errorMessage":"Rate limit reached"}"#, to: viewModel)
        #expect(try presence().title(at: retryAt) == L10n.t("hud.presence.retrying", 4, 5))
    }

    /// A request waiting for this Mac to get back online is not a counted
    /// retry, so the line says it is waiting for the internet instead of
    /// showing "Retrying 0/0" with the connection error.
    @Test func networkWaitShowsOnThePresenceLineInsteadOfARetryCount() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: storage)
        apply(snapshot(sessionID: "session-a", title: "Offline", status: .running, revision: 1), to: viewModel)

        applyAutoRetry(sessionID: "session-a", retry: #"{"attempt":0,"maxAttempts":0,"errorMessage":"fetch failed","waitingForNetwork":true}"#, to: viewModel)
        let card = try #require(viewModel.sessions.first)
        let line = try #require(PickyConversationPresencePresentation.make(
            isRunning: card.status == .running, isWaitingForInput: false, activeTool: nil,
            autoRetry: card.autoRetry, startedAt: nil
        ))
        #expect(line.phase == .waitingForNetwork)
        #expect(line.detail == nil)
        #expect(line.title == L10n.t("hud.presence.waitingForNetwork"))
    }

    @Test func metaPatchDistinguishesExplicitClearFromAbsentField() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickyProjectionReplayFixtures.makeViewModel(sessionProjectionStorage: storage)
        apply(snapshot(sessionID: "session-a", title: "Initial", status: .running, revision: 1, thinkingPreview: "Thinking"), to: viewModel)

        apply(transaction(sessionID: "session-a", baseRevision: 1, revision: 2, mutations: #"[{"type":"metaPatch","patch":{"thinkingPreview":null}}]"#), to: viewModel)
        apply(transaction(sessionID: "session-a", baseRevision: 2, revision: 3, mutations: #"[{"type":"metaPatch","patch":{"title":"Renamed"}}]"#), to: viewModel)

        let metadata = storage.registry.sessionStore(sessionID: "session-a").metaStore.metadataState.loadedValue
        #expect(metadata?.thinkingPreview == nil)
        #expect(metadata?.title == "Renamed")
    }

    @Test func bootstrapSeedsTerminalNotificationDedupBeforeLaterProjectionTransactions() throws {
        let notifications = PickyNoopNotificationCenter()
        let viewModel = makeViewModel(
            client: FakePickyAgentClient(),
            storage: PickyRegistrySessionProjectionStorage(),
            notificationCenter: notifications,
            notificationPreferencesProvider: PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
                notifyOnCompleted: true,
                notifyOnFailed: true,
                notifyOnWaitingForInput: true
            ))
        )

        apply(snapshot(sessionID: "historical", title: "Historical", status: .completed, revision: 1), to: viewModel)
        apply(transaction(sessionID: "historical", baseRevision: 1, revision: 2, mutations: #"[{"type":"metaPatch","patch":{"lastSummary":"Still historical"}}]"#), to: viewModel)

        #expect(notifications.delivered.isEmpty)
    }

    @Test func piSessionPathMetaPatchInvalidatesLoadedSlashCommandsDespiteLogDerivedPresentation() async throws {
        let client = FakePickyAgentClient()
        let viewModel = makeViewModel(client: client, storage: PickyRegistrySessionProjectionStorage())
        apply(snapshot(
            sessionID: "commands",
            title: "Commands",
            status: .running,
            revision: 1,
            extraProjectionFields: ",\"piSessionFilePath\":\"/tmp/pi-a.jsonl\",\"logs\":[\"pi session: /tmp/pi-a.jsonl\"]"
        ), to: viewModel)
        viewModel.ensureSlashCommandsLoaded(sessionID: "commands")
        await waitUntil { client.sentCommands.contains { $0.type == .listSlashCommands } }
        let requestID = try #require(client.sentCommands.last { $0.type == .listSlashCommands }?.id)
        viewModel.apply(.protocolEvent(PickyEventEnvelope(
            id: "commands-loaded",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionReplayFixtures.bootstrapDate,
            event: .slashCommandsSnapshot(sessionId: "commands", requestId: requestID, commands: [PickySlashCommand(name: "help", description: nil, source: .builtin)])
        )))
        #expect(viewModel.hasLoadedSlashCommands(sessionID: "commands"))

        apply(transaction(sessionID: "commands", baseRevision: 1, revision: 2, mutations: "[{\"type\":\"metaPatch\",\"patch\":{\"piSessionFilePath\":\"/tmp/pi-b.jsonl\"}}]"), to: viewModel)

        #expect(!viewModel.hasLoadedSlashCommands(sessionID: "commands"))
        #expect(viewModel.sessions.first?.piSessionFilePath == "/tmp/pi-a.jsonl")
    }

    @Test func projectionLogAndMetadataChangesInvalidateLoadedSlashCommands() async throws {
        let client = FakePickyAgentClient()
        let viewModel = makeViewModel(client: client, storage: PickyRegistrySessionProjectionStorage())
        apply(snapshot(
            sessionID: "commands",
            title: "Commands",
            status: .running,
            revision: 1,
            extraProjectionFields: ",\"piSessionFilePath\":\"/tmp/pi.jsonl\""
        ), to: viewModel)

        viewModel.ensureSlashCommandsLoaded(sessionID: "commands")
        await waitUntil { client.sentCommands.contains { $0.type == .listSlashCommands } }
        let requestID = try #require(client.sentCommands.last { $0.type == .listSlashCommands }?.id)
        viewModel.apply(.protocolEvent(PickyEventEnvelope(
            id: "commands-loaded",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionReplayFixtures.bootstrapDate,
            event: .slashCommandsSnapshot(sessionId: "commands", requestId: requestID, commands: [PickySlashCommand(name: "help", description: nil, source: .builtin)])
        )))
        #expect(viewModel.hasLoadedSlashCommands(sessionID: "commands"))

        apply(transaction(sessionID: "commands", baseRevision: 1, revision: 2, mutations: #"[{"type":"logAppend","line":"pi session: /tmp/pi.jsonl"}]"#), to: viewModel)

        #expect(!viewModel.hasLoadedSlashCommands(sessionID: "commands"))

        viewModel.ensureSlashCommandsLoaded(sessionID: "commands")
        await waitUntil { client.sentCommands.filter { $0.type == .listSlashCommands }.count == 2 }
        let refreshedRequestID = try #require(client.sentCommands.last { $0.type == .listSlashCommands }?.id)
        viewModel.apply(.protocolEvent(PickyEventEnvelope(
            id: "commands-reloaded",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: PickyProjectionReplayFixtures.bootstrapDate,
            event: .slashCommandsSnapshot(sessionId: "commands", requestId: refreshedRequestID, commands: [PickySlashCommand(name: "help", description: nil, source: .builtin)])
        )))
        #expect(viewModel.hasLoadedSlashCommands(sessionID: "commands"))

        apply(transaction(sessionID: "commands", baseRevision: 2, revision: 3, mutations: #"[{"type":"metaPatch","patch":{"cwd":"/tmp/new-cwd"}}]"#), to: viewModel)

        #expect(!viewModel.hasLoadedSlashCommands(sessionID: "commands"))
    }

    @Test func recoverySnapshotsReplayTransitionsAndEverySnapshotCarriesTheDaemonUnreadMark() async throws {
        let recoveryClient = FakePickyAgentClient()
        let recoveryViewModel = makeViewModel(client: recoveryClient, storage: PickyRegistrySessionProjectionStorage())
        apply(snapshot(sessionID: "recovery", title: "Recovery", status: .running, revision: 1), to: recoveryViewModel)
        apply(transaction(sessionID: "recovery", baseRevision: 2, revision: 3, mutations: #"[{"type":"metaPatch","patch":{"title":"Buffered"}}]"#), to: recoveryViewModel)
        await waitUntil { recoveryClient.sentCommands.contains { $0.type == .getSessionProjectionSnapshot } }
        let recoveryRequest = try #require(recoveryClient.sentCommands.first { $0.type == .getSessionProjectionSnapshot })

        apply(snapshot(sessionID: "recovery", title: "Recovered", status: .completed, revision: 2, requestID: recoveryRequest.requestId, extraProjectionFields: #","unread":true"#), to: recoveryViewModel)

        #expect(recoveryViewModel.pendingDoneFlashSessionIDs.contains("recovery"))
        #expect(recoveryViewModel.unreadSessionIDs.contains("recovery"))

        let bootstrapViewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage())
        apply(snapshot(sessionID: "bootstrap", title: "Bootstrap", status: .running, revision: 1), to: bootstrapViewModel)
        apply(snapshot(sessionID: "bootstrap", title: "Bootstrap", status: .completed, revision: 2), to: bootstrapViewModel)

        #expect(!bootstrapViewModel.pendingDoneFlashSessionIDs.contains("bootstrap"))
        #expect(!bootstrapViewModel.unreadSessionIDs.contains("bootstrap"))

        // A mark the daemon persisted before an app restart shows again on bootstrap,
        // without replaying the completion flash.
        apply(snapshot(sessionID: "restarted", title: "Restarted", status: .completed, revision: 4, extraProjectionFields: #","unread":true"#), to: bootstrapViewModel)
        #expect(bootstrapViewModel.unreadSessionIDs.contains("restarted"))
        #expect(!bootstrapViewModel.pendingDoneFlashSessionIDs.contains("restarted"))
        apply(snapshot(sessionID: "archived-unread", title: "Archived", status: .completed, revision: 1, archived: true, extraProjectionFields: #","unread":true"#), to: bootstrapViewModel)
        #expect(!bootstrapViewModel.unreadSessionIDs.contains("archived-unread"))
    }

    @Test func recoveryTerminalSnapshotsNeverEmitCompletedBanners() async throws {
        let preferences = PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
            notifyOnCompleted: true,
            notifyOnFailed: true,
            notifyOnWaitingForInput: true
        ))

        let archivedClient = FakePickyAgentClient()
        let archivedNotifications = PickyNoopNotificationCenter()
        let archivedViewModel = makeViewModel(
            client: archivedClient,
            storage: PickyRegistrySessionProjectionStorage(),
            notificationCenter: archivedNotifications,
            notificationPreferencesProvider: preferences
        )
        apply(snapshot(sessionID: "archived", title: "Archived", status: .running, revision: 1, archived: true), to: archivedViewModel)
        apply(transaction(sessionID: "archived", baseRevision: 2, revision: 3, mutations: #"[{"type":"metaPatch","patch":{"title":"Gap"}}]"#), to: archivedViewModel)
        await waitUntil { archivedClient.sentCommands.contains { $0.type == .getSessionProjectionSnapshot } }
        let archivedRecovery = try #require(archivedClient.sentCommands.first { $0.type == .getSessionProjectionSnapshot })
        apply(snapshot(sessionID: "archived", title: "Archived", status: .completed, revision: 2, requestID: archivedRecovery.requestId, archived: true), to: archivedViewModel)

        #expect(archivedViewModel.archivedSessions.first?.status == .completed)
        #expect(archivedNotifications.delivered.isEmpty)

        let activeClient = FakePickyAgentClient()
        let activeNotifications = PickyNoopNotificationCenter()
        let activeViewModel = makeViewModel(
            client: activeClient,
            storage: PickyRegistrySessionProjectionStorage(),
            notificationCenter: activeNotifications,
            notificationPreferencesProvider: preferences
        )
        apply(snapshot(sessionID: "active", title: "Active", status: .running, revision: 1), to: activeViewModel)
        apply(transaction(sessionID: "active", baseRevision: 2, revision: 3, mutations: #"[{"type":"metaPatch","patch":{"title":"Gap"}}]"#), to: activeViewModel)
        await waitUntil { activeClient.sentCommands.contains { $0.type == .getSessionProjectionSnapshot } }
        let activeRecovery = try #require(activeClient.sentCommands.first { $0.type == .getSessionProjectionSnapshot })
        apply(snapshot(sessionID: "active", title: "Active", status: .completed, revision: 2, requestID: activeRecovery.requestId), to: activeViewModel)

        #expect(activeNotifications.delivered.isEmpty)
    }

    @Test func terminalTransactionPublishesPinnedV2BudgetAndPreservesAttentionEffects() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickyProjectionReplayFixtures.makeViewModel(sessionProjectionStorage: storage)
        apply(snapshot(sessionID: PickyProjectionReplayFixtures.terminalSessionID, title: "Terminal", status: .running, revision: 1), to: viewModel)
        var publishCount = 0
        let cancellable = viewModel.objectWillChange.sink { publishCount += 1 }

        apply(transaction(
            sessionID: PickyProjectionReplayFixtures.terminalSessionID,
            baseRevision: 1,
            revision: 2,
            mutations: """
            [{"type":"metaPatch","patch":{"status":"completed","lastSummary":"Completed the investigation.","unread":true}},{"type":"messagesImport","messages":[{"id":"assistant-terminal","kind":"agent_text","createdAt":"2026-08-25T00:00:01.000Z","text":"Completed"}]},{"type":"artifactUpsert","artifact":{"id":"artifact-terminal","kind":"github","title":"#123","updatedAt":"2026-08-25T00:00:01.000Z","url":"https://github.com/orbitlab/picky/pull/123"}},{"type":"finalAnswerSet","finalAnswer":"Completed"}]
            """
        ), to: viewModel)

        // One facade relay plus done-flash and unread publications. Unchanged
        // disclosure choices no longer publish (the retired v1 baseline was 62).
        #expect(publishCount == 3)
        #expect(viewModel.pendingDoneFlashSessionIDs.contains(PickyProjectionReplayFixtures.terminalSessionID))
        #expect(viewModel.unreadSessionIDs.contains(PickyProjectionReplayFixtures.terminalSessionID))
        withExtendedLifetime(cancellable) {}
    }

    @Test func bulkArchiveDeletionRemovesArchivedV2SessionsButPreservesUnarchivedActivePickle() async {
        let client = FakePickyAgentClient()
        let storage = PickyRegistrySessionProjectionStorage()
        let archive = V2ArchiveStore()
        let viewModel = makeViewModel(client: client, storage: storage, archiveStore: archive)
        apply(snapshot(sessionID: "active", title: "Active", status: .running, revision: 1, archived: true), to: viewModel)
        apply(snapshot(sessionID: "finished", title: "Finished", status: .completed, revision: 1, archived: true), to: viewModel)
        apply(snapshot(sessionID: "unarchived", title: "Unarchived", status: .running, revision: 1, archived: false), to: viewModel)

        viewModel.deleteAllArchivedSessions()
        await waitUntil { storage.registry.archivedSessionIDs.isEmpty }

        #expect(viewModel.archivedSessions.isEmpty)
        #expect(storage.registry.archivedSessionIDs.isEmpty)
        #expect(archive.archivedSessionIDs.isEmpty)
        #expect(archive.manuallyArchivedSessionIDs.isEmpty)
        #expect(storage.registry.activeSessionIDs == ["unarchived"])
        #expect(viewModel.sessions.map(\.id) == ["unarchived"])
        #expect(Set(client.sentCommands.filter { $0.type == .deleteSession }.compactMap(\.sessionId)) == ["active", "finished"])
    }

    // MARK: - Published projection transitions

    @Test func terminalTransitionIsPublishedOnlyForTheFirstTerminalArrival() throws {
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage())
        let recorder = TransitionRecorder(viewModel.sessionProjectionTransitions)

        apply(snapshot(sessionID: "work", title: "Work", status: .running, revision: 1), to: viewModel)
        #expect(recorder.terminals.isEmpty)

        apply(transaction(sessionID: "work", baseRevision: 1, revision: 2,
                          mutations: #"[{"type":"metaPatch","patch":{"status":"completed"}}]"#), to: viewModel)
        #expect(recorder.terminals == [PickySessionTerminalTransition(sessionID: "work", status: .completed)])

        // A terminal status the session already holds, whether it arrives as
        // another transaction or as a reconnect snapshot, is not a new arrival.
        apply(transaction(sessionID: "work", baseRevision: 2, revision: 3,
                          mutations: #"[{"type":"metaPatch","patch":{"status":"completed"}}]"#), to: viewModel)
        apply(snapshot(sessionID: "work", title: "Work", status: .completed, revision: 4), to: viewModel)
        #expect(recorder.terminals.count == 1)
    }

    @Test func nonTerminalStatusesPublishNoTerminalTransition() throws {
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage())
        let recorder = TransitionRecorder(viewModel.sessionProjectionTransitions)

        apply(snapshot(sessionID: "work", title: "Work", status: .running, revision: 1), to: viewModel)
        apply(transaction(sessionID: "work", baseRevision: 1, revision: 2,
                          mutations: #"[{"type":"metaPatch","patch":{"status":"waiting_for_input"}}]"#), to: viewModel)
        apply(transaction(sessionID: "work", baseRevision: 2, revision: 3,
                          mutations: #"[{"type":"metaPatch","patch":{"status":"blocked"}}]"#), to: viewModel)

        #expect(recorder.terminals.isEmpty)
    }

    @Test func archivedSessionRepublishingItsTerminalStatusPublishesNothing() throws {
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage())
        let recorder = TransitionRecorder(viewModel.sessionProjectionTransitions)

        // Archived sessions keep a registry store, so the previous status is
        // still readable and a re-send is recognized as a repeat.
        apply(snapshot(sessionID: "done", title: "Done", status: .completed, revision: 1, archived: true), to: viewModel)
        #expect(recorder.terminals == [PickySessionTerminalTransition(sessionID: "done", status: .completed)])

        apply(snapshot(sessionID: "done", title: "Done", status: .completed, revision: 2, archived: true), to: viewModel)
        #expect(recorder.terminals.count == 1)
    }

    @Test func summaryPresentationFollowsSnapshotEveryTimeAndTransactionFieldChangesOnly() throws {
        let viewModel = makeViewModel(client: FakePickyAgentClient(), storage: PickyRegistrySessionProjectionStorage())
        let recorder = TransitionRecorder(viewModel.sessionProjectionTransitions)

        apply(snapshot(sessionID: "work", title: "Work", status: .running, revision: 1), to: viewModel)
        apply(snapshot(sessionID: "work", title: "Work", status: .running, revision: 2), to: viewModel)
        #expect(recorder.summaries.count == 2, "a snapshot republishes the whole projection, so it always re-announces")

        // A patch that touches nothing the summary is composed from stays silent.
        apply(transaction(sessionID: "work", baseRevision: 2, revision: 3,
                          mutations: #"[{"type":"metaPatch","patch":{"updatedAt":"2026-08-25T00:00:09.000Z"}}]"#), to: viewModel)
        #expect(recorder.summaries.count == 2)

        apply(transaction(sessionID: "work", baseRevision: 3, revision: 4,
                          mutations: #"[{"type":"metaPatch","patch":{"lastSummary":"Reviewing the diff"}}]"#), to: viewModel)
        #expect(recorder.summaries.last == PickySessionSummaryPresentation(
            sessionID: "work",
            title: "Work",
            status: .running,
            lastSummary: "Reviewing the diff"
        ))
        #expect(recorder.summaries.count == 3)
    }

    @MainActor
    private final class TransitionRecorder {
        private(set) var terminals: [PickySessionTerminalTransition] = []
        private(set) var summaries: [PickySessionSummaryPresentation] = []
        private var cancellables: [AnyCancellable] = []

        init(_ publisher: PickySessionProjectionTransitionPublisher) {
            cancellables.append(publisher.sessionBecameTerminal.sink { [weak self] in self?.terminals.append($0) })
            cancellables.append(publisher.summaryPresentationChanged.sink { [weak self] in self?.summaries.append($0) })
        }
    }

    private func makeViewModel(
        client: FakePickyAgentClient,
        storage: PickyRegistrySessionProjectionStorage,
        notificationCenter: PickyNotificationDelivering = PickyNoopNotificationCenter(),
        isConversationCardVisible: @escaping (String) -> Bool = { _ in false },
        notificationPreferencesProvider: PickyNotificationPreferencesProviding = PickyStubNotificationPreferences(),
        selectionStore: PickySessionSelectionStoring = V2SelectionStore(),
        archiveStore: PickySessionArchiveStoring = V2ArchiveStore(),
        dockLayoutStore: PickyDockLayoutStoring = PickyNoopDockLayoutStore(),
        toolHistoryPresenter: PickyToolHistoryPresenting? = nil
    ) -> PickySessionListViewModel {
        PickySessionListViewModel(
            client: client,
            notificationCenter: notificationCenter,
            isConversationCardVisible: isConversationCardVisible,
            notificationPreferencesProvider: notificationPreferencesProvider,
            selectionStore: selectionStore,
            archiveStore: archiveStore,
            manualOrderStore: V2ManualOrderStore(),
            composerDraftStore: V2ComposerDraftStore(),
            composerAttachmentDraftStore: V2AttachmentDraftStore(),
            dockLayoutStore: dockLayoutStore,
            toolHistoryPresenter: toolHistoryPresenter,
            sessionProjectionStorage: storage
        )
    }

    private func apply(_ snapshot: PickySessionProjectionSnapshot, to viewModel: PickySessionListViewModel) {
        viewModel.apply(.protocolEvent(PickyEventEnvelope(id: "snapshot-\(snapshot.sessionId)-\(snapshot.revision)", protocolVersion: pickyAgentProtocolVersion, timestamp: PickyProjectionReplayFixtures.bootstrapDate, event: .sessionProjectionSnapshot(snapshot))))
    }

    private func apply(_ transaction: PickySessionProjectionTransaction, to viewModel: PickySessionListViewModel) {
        viewModel.apply(.protocolEvent(PickyEventEnvelope(id: "transaction-\(transaction.sessionId)-\(transaction.revision)", protocolVersion: pickyAgentProtocolVersion, timestamp: PickyProjectionReplayFixtures.terminalDate, event: .sessionProjectionTransaction(transaction))))
    }

    private func snapshot(sessionID: String, title: String, status: PickySessionStatus, revision: Int, requestID: String? = nil, thinkingPreview: String? = nil, archived: Bool? = nil, extraProjectionFields: String = "") -> PickySessionProjectionSnapshot {
        let request = requestID.map { "\"requestId\":\"\($0)\"," } ?? ""
        let preview = thinkingPreview.map { ",\"thinkingPreview\":\"\($0)\"" } ?? ""
        let archive = archived.map { ",\"archived\":\($0)" } ?? ""
        let json = """
        {
          \(request)"sessionId":"\(sessionID)","epoch":"epoch-1","revision":\(revision),"complete":true,"omittedFields":[],
          "projection":{"id":"\(sessionID)","title":"\(title)","status":"\(status.rawValue)","createdAt":"2026-08-25T00:00:00.000Z","updatedAt":"2026-08-25T00:00:00.000Z"\(preview)\(archive)\(extraProjectionFields)}
        }
        """
        return try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: Data(json.utf8))
    }

    private func terminalSyncOutcome(sessionID: String, importedMessageCount: Int) -> PickyTerminalSessionSyncOutcome {
        let json = """
        {"sessionId":"\(sessionID)","baselineFound":true,"importedMessageCount":\(importedMessageCount)}
        """
        return try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickyTerminalSessionSyncOutcome.self, from: Data(json.utf8))
    }

    private func applyReplyWriting(sessionID: String, writing: Bool, to viewModel: PickySessionListViewModel) {
        let json = """
        {"id":"reply-writing-\(sessionID)-\(writing)","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-08-25T00:00:01.000Z","type":"sessionReplyWritingUpdated","sessionId":"\(sessionID)","writing":\(writing)}
        """
        let envelope = try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
        viewModel.apply(.protocolEvent(envelope))
    }

    private func applyAutoRetry(sessionID: String, retry: String, to viewModel: PickySessionListViewModel) {
        let json = """
        {"id":"auto-retry-\(sessionID)-\(retry.hashValue)","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-10-04T00:00:01.000Z","type":"sessionAutoRetryUpdated","sessionId":"\(sessionID)","retry":\(retry)}
        """
        let envelope = try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
        viewModel.apply(.protocolEvent(envelope))
    }

    private func applyToolCallPreparing(sessionID: String, preparing: Bool, to viewModel: PickySessionListViewModel) {
        let json = """
        {"id":"tool-call-preparing-\(sessionID)-\(preparing)","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-08-25T00:00:01.000Z","type":"sessionToolCallPreparingUpdated","sessionId":"\(sessionID)","preparing":\(preparing)}
        """
        let envelope = try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
        viewModel.apply(.protocolEvent(envelope))
    }

    private func transaction(sessionID: String, baseRevision: Int, revision: Int, mutations: String) -> PickySessionProjectionTransaction {
        let json = """
        {"sessionId":"\(sessionID)","epoch":"epoch-1","baseRevision":\(baseRevision),"revision":\(revision),"mutations":\(mutations)}
        """
        return try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self, from: Data(json.utf8))
    }

    private func waitUntil(_ predicate: () -> Bool) async {
        for _ in 0..<100 where !predicate() {
            await Task.yield()
        }
        #expect(predicate())
    }
}

private final class ProjectionInvalidationCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    var count: Int { lock.withLock { value } }
    func increment() { lock.withLock { value += 1 } }
}

private final class V2SelectionStore: PickySessionSelectionStoring {
    var selectedSessionID: String?
    var hoveredVoiceFollowUpSessionID: String?
    var screenContextTargetSessionID: String?
    var screenContextTargetSticky = false
    func setScreenContextTarget(sessionID: String?, sticky: Bool) { screenContextTargetSessionID = sessionID; screenContextTargetSticky = sticky }
}
private final class V2ArchiveStore: PickySessionArchiveStoring { var archivedSessionIDs = Set<String>(); var manuallyArchivedSessionIDs = Set<String>() }
private final class V2ManualOrderStore: PickySessionManualOrderStoring { var manualOrder: [String] = [] }
private final class V2ComposerDraftStore: PickyComposerDraftStoring { func draft(for _: String) -> String? { nil }; func setDraft(_: String?, for _: String) {}; func prune(knownSessionIDs _: Set<String>) {} }
private final class V2AttachmentDraftStore: PickyComposerAttachmentDraftStoring { func attachmentPaths(for _: String) -> [String] { [] }; func setAttachmentPaths(_: [String], for _: String) {}; func prune(knownSessionIDs _: Set<String>) {} }

private extension PickyProjectionSectionState {
    var loadedValue: Value? { if case .loaded(let value) = self { value } else { nil } }
}


@MainActor
private final class ToolCallPanelHostDouble: PickyReportSidePanelHosting {
    var outcome: PickyReportSidePanelOutcome = .presented
    private(set) var models: [PickyToolCallPanelModel] = []
    var presentedReportDocumentID: String? { nil }
    func presentReport(_ document: PickyReportDocument, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome { outcome }
    func presentToolCalls(_ model: PickyToolCallPanelModel, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome {
        guard outcome == .presented else { return outcome }
        models.append(model)
        return .presented
    }
    private(set) var workProcesses: [PickyWorkProcessPanelModel] = []
    func presentWorkProcess(_ model: PickyWorkProcessPanelModel, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome {
        guard outcome == .presented else { return outcome }
        workProcesses.append(model)
        return .presented
    }
    func dismissReport() {}
}

@MainActor
private final class ToolHistoryCapturePresenter: PickyToolHistoryPresenting {
    var model: PickyToolHistoryViewerModel?

    func openHistory(
        sessionID: String, title: String, scope: PickyToolHistoryScope,
        snapshotProvider: @escaping () -> PickyToolHistorySnapshot,
        updates: AnyPublisher<PickyToolHistorySnapshot, Never>,
        detailLoader: @escaping PickyToolHistoryDetailLoader
    ) {
        let model = PickyToolHistoryViewerModel(title: title, snapshot: snapshotProvider(), scope: scope,
                                              refresh: snapshotProvider, detailLoader: detailLoader)
        model.connect(updates: updates)
        self.model = model
    }
}
