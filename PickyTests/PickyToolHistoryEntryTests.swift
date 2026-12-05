//
//  PickyToolHistoryEntryTests.swift
//  PickyTests
//
//  Verifies the pure renderer turning PickyToolActivity into structured entries.
//

import Testing
import Foundation
@testable import Picky

struct PickyToolHistoryEntryTests {
    @Test func categorizesKnownAndUnknownToolNames() {
        #expect(PickyToolHistoryRenderer.category(for: "read") == .read)
        #expect(PickyToolHistoryRenderer.category(for: "Bash") == .bash)
        #expect(PickyToolHistoryRenderer.category(for: "Edit") == .edit)
        #expect(PickyToolHistoryRenderer.category(for: "multiedit") == .edit)
        #expect(PickyToolHistoryRenderer.category(for: "write") == .write)
        #expect(PickyToolHistoryRenderer.category(for: "mcp__example__jira_getissue") == .other)
    }

    @Test func filePathPolicyOpensAbsoluteAndTildeExpandedPathsOnly() throws {
        let absoluteURL = try #require(PickyToolHistoryFilePathPolicy.urlToOpen(for: "/tmp/Picky Tool History.txt"))
        #expect(absoluteURL.path == "/tmp/Picky Tool History.txt")

        let homeDirectory = FileManager.default.homeDirectoryForCurrentUser.path
        let tildeURL = try #require(PickyToolHistoryFilePathPolicy.urlToOpen(for: "~/Documents/tool-history.txt"))
        #expect(tildeURL.path == "\(homeDirectory)/Documents/tool-history.txt")

        let namedTildeURL = try #require(
            PickyToolHistoryFilePathPolicy.urlToOpen(for: "~\(NSUserName())/Documents/tool-history.txt")
        )
        #expect(namedTildeURL.path == "\(homeDirectory)/Documents/tool-history.txt")

        #expect(PickyToolHistoryFilePathPolicy.urlToOpen(for: "Picky/HUD/PickyHUDView.swift") == nil)
        #expect(PickyToolHistoryFilePathPolicy.urlToOpen(for: "") == nil)
    }

    @Test func relativeFilePathsUseOnlyTheSessionWorkingDirectory() throws {
        let url = try #require(PickyToolHistoryFilePathPolicy.urlToOpen(
            for: "../shared/Tool History.swift", workingDirectory: "/tmp/project"
        ))
        #expect(url.path == "/tmp/shared/Tool History.swift")
        #expect(PickyToolHistoryFilePathPolicy.urlToOpen(for: "file.swift", workingDirectory: "relative") == nil)
        #expect(PickyToolHistoryFilePathPolicy.urlToOpen(for: "", workingDirectory: "/tmp/project") == nil)
        #expect(PickyToolHistoryFilePathPolicy.urlToOpen(for: "/tmp/file.swift", workingDirectory: "/other")?.path == "/tmp/file.swift")
    }

    @Test func readEntryExtractsFileAndRange() {
        let tool = PickyToolActivity(
            toolCallId: "call-1",
            name: "read",
            status: "succeeded",
            preview: "240 lines",
            argsPreview: #"{"path":"Picky/HUD/PickyHUDView.swift","offset":1,"limit":50}"#,
            resultPreview: "line one\nline two\nline three"
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)
        #expect(entry.category == .read)
        #expect(entry.status == .succeeded)
        guard case let .read(file, range) = entry.detail else {
            Issue.record("Expected read detail, got \(entry.detail)")
            return
        }
        #expect(file == "Picky/HUD/PickyHUDView.swift")
        #expect(range == "L1–L50")
        #expect(entry.result?.text == "line one\nline two\nline three")
        #expect(entry.result.map { PickyToolHistoryRenderer.summarizeReadResult($0.text) }?.contains("3 lines") == true)
    }

    @Test func bashEntryExposesCommandAndOutput() {
        let tool = PickyToolActivity(
            toolCallId: "call-2",
            name: "bash",
            status: "succeeded",
            preview: nil,
            argsPreview: #"{"command":"pnpm test"}"#,
            resultPreview: "Tests 316 passed"
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 2)
        #expect(entry.category == .bash)
        guard case let .bash(command, title) = entry.detail else {
            Issue.record("Expected bash detail")
            return
        }
        #expect(command == "pnpm test")
        #expect(title == nil)
        #expect(entry.result?.text == "Tests 316 passed")
    }

    @Test func bashEntryExposesTitleWhenProvided() {
        let tool = PickyToolActivity(
            toolCallId: "call-2a",
            name: "bash",
            status: "succeeded",
            argsPreview: #"{"command":"pnpm test","title":"에이전트 테스트 실행"}"#
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 2)
        guard case let .bash(command, title) = entry.detail else {
            Issue.record("Expected bash detail")
            return
        }
        #expect(command == "pnpm test")
        #expect(title == "에이전트 테스트 실행")
    }

    @Test func bashEntryRecoversCommandFromTruncatedJson() {
        let truncatedArgs = #"{"command":"xcodebuild -project Picky.xcodeproj -scheme Picky -destination 'platform=macOS' test -only-testing:PickyTests/Foo""# // missing closing quote/brace
        let tool = PickyToolActivity(
            toolCallId: "call-2b",
            name: "bash",
            status: "running",
            argsPreview: truncatedArgs
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)
        guard case let .bash(command, _) = entry.detail else {
            Issue.record("Expected bash detail")
            return
        }
        #expect(command?.contains("xcodebuild") == true)
        #expect(command?.contains("only-testing") == true)
    }

    @Test func editEntryParsesEditsArrayAndKeyAliases() {
        let tool = PickyToolActivity(
            toolCallId: "call-3",
            name: "edit",
            status: "succeeded",
            preview: nil,
            argsPreview: #"{"path":"a.swift","edits":[{"oldText":"foo","newText":"bar"},{"old_string":"baz","new_string":"qux"}]}"#
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 3)
        guard case let .edit(file, changes) = entry.detail else {
            Issue.record("Expected edit detail")
            return
        }
        #expect(file == "a.swift")
        #expect(changes == [
            PickyToolHistoryEditChange(oldText: "foo", newText: "bar"),
            PickyToolHistoryEditChange(oldText: "baz", newText: "qux"),
        ])
    }

    @Test func writeEntryReadsContent() {
        let tool = PickyToolActivity(
            toolCallId: "call-4",
            name: "write",
            status: "succeeded",
            argsPreview: #"{"path":"new.swift","content":"hello"}"#
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 4)
        guard case let .write(file, content) = entry.detail else {
            Issue.record("Expected write detail")
            return
        }
        #expect(file == "new.swift")
        #expect(content == "hello")
    }

    @Test func editEntryRecoversPathAndFirstChangeFromTruncatedJson() {
        let truncatedArgs = "{\"path\":\"Picky/HUD/Foo.swift\",\"edits\":[{\"oldText\":\"let old = 1\\nlet more = \\\"quoted"
        let tool = PickyToolActivity(
            toolCallId: "call-3b",
            name: "edit",
            status: "running",
            argsPreview: truncatedArgs
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)
        guard case let .edit(file, changes) = entry.detail else {
            Issue.record("Expected edit detail")
            return
        }
        #expect(file == "Picky/HUD/Foo.swift")
        #expect(changes.count == 1)
        #expect(changes.first?.oldText.contains("let old = 1\nlet more = \"quoted") == true)
    }

    @Test func writeEntryRecoversPathAndContentFromTruncatedJson() {
        let truncatedArgs = "{\"path\":\"Sources/NewFile.swift\",\"content\":\"line 1\\nline 2"
        let tool = PickyToolActivity(
            toolCallId: "call-4b",
            name: "write",
            status: "running",
            argsPreview: truncatedArgs
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)
        guard case let .write(file, content) = entry.detail else {
            Issue.record("Expected write detail")
            return
        }
        #expect(file == "Sources/NewFile.swift")
        #expect(content == "line 1\nline 2")
    }

    @Test func otherToolUsesPrettyJsonAndKeepsResult() {
        let tool = PickyToolActivity(
            toolCallId: "call-5",
            name: "mcp__example__jira_getissue",
            status: "succeeded",
            argsPreview: #"{"issue_key":"COM-123","fields":"summary"}"#,
            resultPreview: "{\"key\":\"COM-123\"}"
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 5)
        #expect(entry.category == .other)
        guard case let .generic(argsJSON) = entry.detail else {
            Issue.record("Expected generic detail")
            return
        }
        #expect(argsJSON?.contains("\"issue_key\"") == true)
        #expect(argsJSON?.contains("  ") == true)
        #expect(entry.result?.text == "{\"key\":\"COM-123\"}")
    }

    @Test func inlineRowSummarizesRegisteredToolsInsteadOfJsonBrace() {
        func row(_ name: String, _ args: String) -> PickyToolCallInlineRow {
            PickyToolCallInlineRow(tool: PickyToolActivity(toolCallId: "c", name: name, status: "running", argsPreview: args), onTap: {})
        }
        let cases: [(name: String, args: String, toolName: String, detail: String?)] = [
            ("bash_async", #"{"action":"start","command":"pnpm test\nmore","title":"agentd 테스트"}"#, "bash_async", "agentd 테스트"),
            ("bash_async", #"{"action":"start","command":"pnpm run build"}"#, "bash_async", "pnpm run build"),
            ("bash_async", #"{"action":"output","jobId":"job-3","lines":50}"#, "bash_async", "output · job-3"),
            ("grep", #"{"pattern":"firstLine","path":"Picky/HUD"}"#, "grep", "firstLine in Picky/HUD"),
            ("web_search", #"{"queries":["swift regex","swiftui list","xcode"]}"#, "web_search", "swift regex +2"),
            ("fetch_content", #"{"url":"https://example.com/docs"}"#, "fetch_content", "example.com/docs"),
            ("vcc_recall", #"{"query":"redis cache decision"}"#, "vcc_recall", "redis cache decision"),
            ("session_recall", #"{"query":"redis cache decision"}"#, "session_recall", "redis cache decision"),
            ("session_recall", ##"{"expand":["#1","#2"]}"##, "session_recall", "#1, #2"),
            ("session_recall", #"{"mode":"touched"}"#, "session_recall", "touched"),
            ("session_recall", ##"{"query":"search","expand":["#1"],"mode":"touched"}"##, "session_recall", "search"),
            ("vcc_recall", ##"{"expand":["#1"],"mode":"touched"}"##, "vcc_recall", "#1"),
            ("session_recall", #"{}"#, "session_recall", nil),
            ("memory_recall", #"{"query":"release policy"}"#, "memory_recall", "release policy"),
            ("memory_remember", #"{"title":"Release rule","content":"Use beta tags"}"#, "memory_remember", "Release rule"),
            ("subagent", #"{"command":"subagent help"}"#, "subagent", "help"),
            ("mcp__creatrip__jira_getissue", #"{"fields":"summary","issue_key":"COM-123"}"#, "jira_getissue", "COM-123"),
            // Truncated preview: regex recovery still finds the command head.
            ("bash_async", #"{"action":"start","command":"xcodebuild -project Picky.xcodeproj test"#, "bash_async", "xcodebuild -project Picky.xcodeproj test"),
            // Unknown tool: neutral key/value, never a promoted label or `{`.
            ("custom_tool", #"{"title":"Invented label","count":3}"#, "custom_tool", "count: 3"),
        ]
        for testCase in cases {
            let row = row(testCase.name, testCase.args)
            #expect(row.displayedToolName == testCase.toolName, "\(testCase.args)")
            #expect(row.displayedDetail == testCase.detail, "\(testCase.args)")
        }
    }

    @Test func resultProjectionPreservesOptionalRepairMetadata() {
        let entry = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(
                toolCallId: "json-result",
                name: "mcp__example__search",
                status: "succeeded",
                resultPreview: #"{"items":[..."#,
                resultJSONPreview: #"{"items":[]}"#,
                resultPreviewTruncated: true,
                resultPreviewRepaired: true
            ),
            index: 1
        )

        #expect(entry.result == PickyToolHistoryResult(
            text: #"{"items":[..."#,
            jsonText: #"{"items":[]}"#,
            isTruncated: true,
            isRepaired: true
        ))
    }

    @Test func subagentRunParsesQuotedTaskFlagsAndInlinePresentation() {
        let tool = PickyToolActivity(
            toolCallId: "subagent-run",
            name: "subagent",
            status: "succeeded",
            argsPreview: #"{"command":"subagent run worker --main -- 'Review the changed files'"}"#,
            resultPreview: "completed"
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)

        guard case let .subagent(mode, agents, task) = entry.detail else {
            Issue.record("Expected structured subagent detail")
            return
        }
        #expect(entry.category == .other)
        #expect(mode == "run · --main")
        #expect(agents == ["worker"])
        #expect(task == "Review the changed files")
        #expect(entry.result?.text == "completed")
        #expect(PickyToolHistoryRenderer.inlineSummary(for: entry.detail) == "run worker · Review the changed files")
        #expect(PickyToolHistoryRenderer.displayCategory(for: entry.detail) == .agent)

        let row = PickyToolCallInlineRow(tool: tool, onTap: {})
        #expect(row.displayedToolName == "subagent")
        #expect(row.displayedDetail == "run worker · Review the changed files")
    }

    @Test func subagentBatchAndChainSummariesListAgents() {
        let batch = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(
                toolCallId: "subagent-batch",
                name: "subagent",
                status: "running",
                argsPreview: #"{"command":"subagent batch --agent worker --task 'first task' --agent verifier --task 'second task' --agent reviewer --task 'third task'"}"#
            ),
            index: 1
        )
        let chain = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(
                toolCallId: "subagent-chain",
                name: "subagent",
                status: "running",
                argsPreview: #"{"command":"subagent chain --agent worker --task 'first task' --agent reviewer --task 'second task'"}"#
            ),
            index: 2
        )

        guard case let .subagent(batchMode, batchAgents, batchTask) = batch.detail else {
            Issue.record("Expected batch detail")
            return
        }
        #expect(batchMode == "batch")
        #expect(batchAgents == ["worker", "verifier", "reviewer"])
        #expect(batchTask == nil)
        #expect(PickyToolHistoryRenderer.inlineSummary(for: batch.detail) == "batch ×3 (worker, verifier, …)")
        #expect(PickyToolHistoryRenderer.inlineSummary(for: chain.detail) == "chain ×2 (worker → reviewer)")

        let status = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(
                toolCallId: "subagent-status",
                name: "subagent",
                status: "succeeded",
                argsPreview: #"{"command":"subagent status #3"}"#
            ),
            index: 3
        )
        #expect(PickyToolHistoryRenderer.inlineSummary(for: status.detail) == "status #3")
    }

    @Test func structuredSubagentSummaryPreservesTruncatedArgsPreview() throws {
        let truncatedArgs = #"{"command":"subagent batch --agent verifier --task \"long verifier task\" --agent reviewer --task \"long reviewer task..."#
        let payload = #"{"toolCallId":"subagent-long-batch","name":"subagent","status":"running","argsPreview":"{\"command\":\"subagent batch --agent verifier --task \\\"long verifier task\\\" --agent reviewer --task \\\"long reviewer task...","subagentSummary":{"action":"batch","agents":["verifier","reviewer","challenger"]}}"#
        let tool = try JSONDecoder().decode(PickyToolActivity.self, from: Data(payload.utf8))
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)

        #expect(tool.argsPreview == truncatedArgs)
        guard case let .subagent(mode, agents, _) = entry.detail else {
            Issue.record("Expected structured subagent batch detail")
            return
        }
        #expect(mode == "batch")
        #expect(agents == ["verifier", "reviewer", "challenger"])
        #expect(PickyToolHistoryRenderer.inlineSummary(for: entry.detail) == "batch ×3 (verifier, reviewer, …)")
    }

    @Test func subagentRecoversTruncatedCommandAndFallsBackForInvalidLaunch() {
        let recovered = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(
                toolCallId: "subagent-truncated",
                name: "subagent",
                status: "running",
                argsPreview: #"{"command":"subagent continue worker -- inspect the current state"#
            ),
            index: 1
        )
        guard case let .subagent(mode, agents, task) = recovered.detail else {
            Issue.record("Expected recovered subagent detail")
            return
        }
        #expect(mode == "continue")
        #expect(agents == ["worker"])
        #expect(task == "inspect the current state")

        let invalid = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(
                toolCallId: "subagent-invalid",
                name: "subagent",
                status: "succeeded",
                argsPreview: #"{"command":"subagent run worker"}"#,
                resultPreview: "unchanged"
            ),
            index: 2
        )
        guard case let .generic(argsJSON) = invalid.detail else {
            Issue.record("Expected generic fallback")
            return
        }
        #expect(argsJSON?.contains("subagent run worker") == true)
        #expect(invalid.result?.text == "unchanged")
    }

    @Test func todoReplaceBuildsChecklistAndInlineSummary() {
        let tool = PickyToolActivity(
            toolCallId: "todo-replace",
            name: "todo_write",
            status: "succeeded",
            argsPreview: #"{"todos":[{"content":"Inspect renderer","status":"completed"},{"content":"Implement policy","status":"in_progress"},{"content":"Run tests","status":"pending"}]}"#
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)

        guard case let .todo(summary, items) = entry.detail else {
            Issue.record("Expected structured todo detail")
            return
        }
        #expect(entry.category == .other)
        #expect(summary == "replace · 3 tasks")
        #expect(items == [
            .init(marker: .done, text: "Inspect renderer"),
            .init(marker: .active, text: "Implement policy"),
            .init(marker: .pending, text: "Run tests"),
        ])
        #expect(PickyToolHistoryRenderer.inlineSummary(for: entry.detail) == "3 tasks · → Implement policy")
        #expect(PickyToolHistoryRenderer.displayCategory(for: entry.detail) == .todo)

        let row = PickyToolCallInlineRow(tool: tool, onTap: {})
        #expect(row.displayedToolName == "todo")
        #expect(row.displayedDetail == "3 tasks · → Implement policy")
    }

    @Test func todoPatchBuildsTransitionSummaryAndChecklist() {
        let tool = PickyToolActivity(
            toolCallId: "todo-patch",
            name: "todowrite",
            status: "succeeded",
            argsPreview: #"{"op":"patch","set":[{"id":"task-1","status":"completed"},{"id":"task-2","content":"Run tests","status":"in_progress"}],"add":[{"content":"Report results","status":"pending"}],"remove":["task-0"]}"#
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)

        guard case let .todo(summary, items) = entry.detail else {
            Issue.record("Expected patch todo detail")
            return
        }
        #expect(summary == "patch · 2 set, 1 add, 1 remove")
        #expect(items == [
            .init(marker: .done, text: "task-1 → completed"),
            .init(marker: .active, text: "Run tests → in_progress"),
            .init(marker: .added, text: "Report results"),
            .init(marker: .removed, text: "task-0"),
        ])
        #expect(PickyToolHistoryRenderer.inlineSummary(for: entry.detail) == "✓ 1 done · → 1 started · + 1 · − 1")
    }

    @Test func invalidTodoPayloadFallsBackToGenericDetail() {
        let tool = PickyToolActivity(
            toolCallId: "todo-invalid",
            name: "todo_write",
            status: "succeeded",
            argsPreview: #"{"todos":[{"content":"Missing status"}]}"#,
            resultPreview: "ignored"
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)
        guard case let .generic(argsJSON) = entry.detail else {
            Issue.record("Expected generic fallback")
            return
        }
        #expect(argsJSON?.contains("Missing status") == true)
        #expect(entry.result?.text == "ignored")
    }

    @Test func durationComputesFromStartAndEnd() {
        let start = Date(timeIntervalSince1970: 1_700_000_000)
        let end = start.addingTimeInterval(0.350)
        let tool = PickyToolActivity(
            toolCallId: "call-6",
            name: "bash",
            status: "succeeded",
            startedAt: start,
            endedAt: end
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 6)
        #expect(entry.durationMs == 350)
    }

    @Test func durationPrefersPiMeasuredExecutionTime() {
        let start = Date(timeIntervalSince1970: 1_700_000_000)
        let tool = PickyToolActivity(
            toolCallId: "call-7",
            name: "bash",
            status: "succeeded",
            startedAt: start,
            endedAt: start.addingTimeInterval(2),
            durationMs: 1_200
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 7)
        #expect(entry.durationMs == 1_200)
    }

    @Test func scopeFiltersToolsByStartedAt() {
        let base = Date(timeIntervalSince1970: 1_700_000_000)
        let tools: [PickyToolActivity] = [
            PickyToolActivity(toolCallId: "t1", name: "bash", status: "succeeded", argsPreview: #"{"command":"a"}"#, startedAt: base),
            PickyToolActivity(toolCallId: "t2", name: "bash", status: "succeeded", argsPreview: #"{"command":"b"}"#, startedAt: base.addingTimeInterval(60)),
            PickyToolActivity(toolCallId: "t3", name: "bash", status: "succeeded", argsPreview: #"{"command":"c"}"#, startedAt: base.addingTimeInterval(120)),
        ]
        let sessionEntries = PickyToolHistoryRenderer.entries(from: tools, scope: .session)
        #expect(sessionEntries.map(\.id) == ["t1", "t2", "t3"])
        let middle = PickyToolHistoryRenderer.entries(from: tools, scope: .dateRange(start: base.addingTimeInterval(30), end: base.addingTimeInterval(90)))
        #expect(middle.map(\.id) == ["t2"])
        let openEnded = PickyToolHistoryRenderer.entries(from: tools, scope: .dateRange(start: base.addingTimeInterval(60), end: nil))
        #expect(openEnded.map(\.id) == ["t2", "t3"])
        let toolWithoutStart = PickyToolActivity(toolCallId: "t4", name: "bash", status: "succeeded", argsPreview: #"{"command":"d"}"#)
        let mixed = PickyToolHistoryRenderer.entries(from: [toolWithoutStart] + tools, scope: .dateRange(start: base, end: nil))
        #expect(mixed.map(\.id) == ["t1", "t2", "t3"]) // tool without startedAt is excluded under bounded range
    }

    @Test func summaryAggregatesCounts() {
        let entries = PickyToolHistoryRenderer.entries(from: [
            PickyToolActivity(toolCallId: "1", name: "read", status: "succeeded", argsPreview: #"{"path":"a"}"#),
            PickyToolActivity(toolCallId: "2", name: "bash", status: "succeeded", argsPreview: #"{"command":"ls"}"#),
            PickyToolActivity(toolCallId: "3", name: "bash", status: "failed", argsPreview: #"{"command":"oops"}"#),
            PickyToolActivity(toolCallId: "4", name: "grep", status: "succeeded", argsPreview: #"{"pattern":"x"}"#),
        ])
        let summary = PickyToolHistorySummary(entries: entries)
        #expect(summary.total == 4)
        #expect(summary.count(of: .read) == 1)
        #expect(summary.count(of: .bash) == 2)
        #expect(summary.count(of: .other) == 1)
    }

    @Test func readRangeFallsBackWhenOffsetOrLimitMissing() {
        let offsetOnly = PickyToolActivity(
            toolCallId: "r-1",
            name: "read",
            status: "succeeded",
            argsPreview: #"{"path":"a.swift","offset":40}"#
        )
        guard case let .read(_, range1) = PickyToolHistoryRenderer.entry(from: offsetOnly, index: 1).detail else {
            Issue.record("Expected read detail"); return
        }
        #expect(range1 == "from L40")

        let limitOnly = PickyToolActivity(
            toolCallId: "r-2",
            name: "read",
            status: "succeeded",
            argsPreview: #"{"path":"a.swift","limit":120}"#
        )
        guard case let .read(_, range2) = PickyToolHistoryRenderer.entry(from: limitOnly, index: 1).detail else {
            Issue.record("Expected read detail"); return
        }
        #expect(range2 == "first 120 lines")

        let neither = PickyToolActivity(
            toolCallId: "r-3",
            name: "read",
            status: "succeeded",
            argsPreview: #"{"path":"a.swift"}"#
        )
        guard case let .read(_, range3) = PickyToolHistoryRenderer.entry(from: neither, index: 1).detail else {
            Issue.record("Expected read detail"); return
        }
        #expect(range3 == nil)
    }

    @Test func statusMapsErrorAndUnknownStrings() {
        let failed = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(toolCallId: "s-1", name: "bash", status: "error", argsPreview: #"{"command":"x"}"#),
            index: 1
        )
        #expect(failed.status == .failed)

        let running = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(toolCallId: "s-2", name: "bash", status: "in_progress", argsPreview: #"{"command":"x"}"#),
            index: 1
        )
        // Anything other than succeeded/failed/error falls back to running, matching
        // the renderer's defensive default so a never-before-seen status string still
        // surfaces a row instead of being silently dropped.
        #expect(running.status == .running)
    }

    @Test func entriesKeptBetweenPassesEqualEntriesBuiltFromScratch() {
        func tool(_ id: String, _ name: String, status: String = "succeeded", args: String, result: String? = "ok", startedAt: Date? = nil) -> PickyToolActivity {
            PickyToolActivity(toolCallId: id, name: name, status: status, preview: result, argsPreview: args, resultPreview: result, startedAt: startedAt)
        }
        let early = Date(timeIntervalSince1970: 1_000)
        let late = Date(timeIntervalSince1970: 2_000)
        let read = tool("t1", "read", args: #"{"path":"a.swift","offset":1,"limit":5}"#, startedAt: early)
        // Arguments cut mid-string, as a 500 character preview leaves them.
        let bash = tool("t2", "bash", status: "running", args: #"{"command":"npm test -- --watch"#, result: nil, startedAt: early)
        let edit = tool("t3", "edit", args: #"{"path":"b.swift","oldText":"a","newText":"b"}"#, startedAt: late)
        let write = tool("t4", "write", args: #"{"path":"c.md","content":"hello"}"#, startedAt: late)
        let bashDone = tool("t2", "bash", args: #"{"command":"npm test -- --watch"#, result: "42 passed", startedAt: early)
        // What a session's tools go through while a Pickle works: a tool is added, one changes in place, one arrives
        // before others, one goes away, and the same list is shown again.
        let passes: [([PickyToolActivity], PickyToolHistoryScope)] = [
            ([read, bash], .session),
            ([read, bash, edit], .session),
            ([read, bashDone, edit], .session),
            ([write, read, bashDone, edit], .session),
            ([write, read, bashDone, edit], .dateRange(start: late, end: nil)),
            ([write, bashDone, edit], .session),
            ([write, bashDone, edit], .session),
            // One id twice with different values, and another session's tools that reuse the ids.
            ([write, bashDone, tool("t2", "read", args: #"{"path":"other.swift"}"#), edit], .session),
            ([tool("t4", "bash", args: #"{"command":"ls"}"#), tool("t2", "write", args: #"{"path":"d.md","content":"x"}"#)], .session),
        ]

        var memo = PickyToolHistoryEntryMemo()
        for (tools, scope) in passes {
            let kept = PickyToolHistoryRenderer.entries(from: tools, scope: scope, memo: &memo)
            #expect(kept == PickyToolHistoryRenderer.entries(from: tools, scope: scope))
        }
    }

    @Test func recoverStringValueDecodesEscapeSequencesFromTruncatedJson() {
        let truncated = #"{"command":"echo \"hi\"\nls -la /tmp\tend""#
        let recovered = PickyToolHistoryRenderer.recoverStringValue(from: truncated, key: "command")
        #expect(recovered == "echo \"hi\"\nls -la /tmp\tend")

        // Missing key falls back to nil instead of fabricating.
        #expect(PickyToolHistoryRenderer.recoverStringValue(from: truncated, key: "path") == nil)
        #expect(PickyToolHistoryRenderer.recoverStringValue(from: nil, key: "command") == nil)
    }

    @Test func genericDetailFallsBackToRawArgsWhenJsonIsInvalid() {
        let invalid = "{not-json: \"oh no\""
        let tool = PickyToolActivity(
            toolCallId: "g-1",
            name: "mcp__unknown__doSomething",
            status: "succeeded",
            argsPreview: invalid,
            resultPreview: "ok"
        )
        let entry = PickyToolHistoryRenderer.entry(from: tool, index: 1)
        guard case let .generic(argsJSON) = entry.detail else {
            Issue.record("Expected generic detail"); return
        }
        // prettyJSON should have returned nil, so the renderer keeps the raw preview
        // verbatim instead of dropping context into the void.
        #expect(argsJSON == invalid)
        #expect(entry.result?.text == "ok")
    }

    @Test func durationReturnsNilWhenBoundsAreMissingOrInverted() {
        let start = Date(timeIntervalSince1970: 1_700_000_000)
        let onlyStart = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(toolCallId: "d-1", name: "bash", status: "running", argsPreview: #"{"command":"x"}"#, startedAt: start),
            index: 1
        )
        #expect(onlyStart.durationMs == nil)

        let inverted = PickyToolHistoryRenderer.entry(
            from: PickyToolActivity(toolCallId: "d-2", name: "bash", status: "succeeded", argsPreview: #"{"command":"x"}"#, startedAt: start, endedAt: start.addingTimeInterval(-1)),
            index: 1
        )
        #expect(inverted.durationMs == nil)
    }

    @Test func categoryFiltersPreserveSourceOrderAndAllowMultipleSelections() {
        let entries = filterEntries()
        let visible = PickyToolHistoryFilterPolicy.filter(
            entries: entries,
            selectedCategories: [.read, .edit]
        )

        #expect(visible.map(\.id) == ["read", "edit"])
    }

    @Test func failureAndTextFiltersCombineWithCategoryFilters() {
        let entries = filterEntries()
        let visible = PickyToolHistoryFilterPolicy.filter(
            entries: entries,
            selectedCategories: [.bash],
            failuresOnly: true,
            query: "RETRY"
        )

        #expect(visible.map(\.id) == ["failed-bash"])
    }

    @Test func searchMatchesRenderedDetailTextCaseInsensitively() {
        let entries = filterEntries()

        #expect(PickyToolHistoryFilterPolicy.filter(entries: entries, query: "config.swift").map(\.id) == ["read"])
        #expect(PickyToolHistoryFilterPolicy.filter(entries: entries, query: "deploy preview").map(\.id) == ["failed-bash"])
        #expect(PickyToolHistoryFilterPolicy.filter(entries: entries, query: "  ").map(\.id) == entries.map(\.id))
    }

    @Test func filterResultKeepsTotalAndReportsNoMatches() {
        let result = PickyToolHistoryFilterPolicy.result(
            entries: filterEntries(),
            selectedCategories: [.write],
            failuresOnly: true,
            query: "missing"
        )

        #expect(result.totalCount == 4)
        #expect(result.visibleCount == 0)
        #expect(result.entries.isEmpty)
    }

    private func filterEntries() -> [PickyToolHistoryEntry] {
        [
            PickyToolHistoryEntry(
                id: "read",
                index: 1,
                name: "read",
                category: .read,
                status: .succeeded,
                durationMs: nil,
                startedAt: nil,
                detail: .read(file: "Config.swift", range: "L1–L10")
            ),
            PickyToolHistoryEntry(
                id: "failed-bash",
                index: 2,
                name: "bash",
                category: .bash,
                status: .failed,
                durationMs: nil,
                startedAt: nil,
                detail: .bash(command: "deploy preview", title: nil),
                result: .init(text: "retry after failure", isTruncated: false, isRepaired: false)
            ),
            PickyToolHistoryEntry(
                id: "edit",
                index: 3,
                name: "edit",
                category: .edit,
                status: .succeeded,
                durationMs: nil,
                startedAt: nil,
                detail: .edit(file: "PickyHUDView.swift", changes: [])
            ),
            PickyToolHistoryEntry(
                id: "write",
                index: 4,
                name: "write",
                category: .write,
                status: .running,
                durationMs: nil,
                startedAt: nil,
                detail: .write(file: "Report.md", content: "draft")
            ),
        ]
    }
}
