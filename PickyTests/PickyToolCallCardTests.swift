import Foundation
import Testing
@testable import Picky

/// The inputs are shaped like what Pi stores: the arguments as JSON, the text
/// the model read (with its notes to the model), and the details Picky's
/// daemon passes on.
struct PickyToolCallCardTests {
    private func card(_ name: String, args: Any?, result: String?, details: Any? = nil, failed: Bool = false, cwd: String? = "/work/app") -> PickyToolCallCard {
        let encode = { (value: Any?) -> String? in
            guard let value else { return nil }
            return String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)
        }
        return PickyToolCallCard.build(name: name, arguments: encode(args), result: result, details: encode(details),
                                       failed: failed, workingDirectory: cwd)
    }

    @Test func commandMovesItsLeadingCdBesideItAndReadsTheExitCodeFromPisNote() {
        let card = card("bash", args: ["command": "cd /work/app/agentd && pnpm test\nnpm run lint", "title": "Run the tests"],
                        result: "FAIL src/a.test.ts\n  expected 1\n\nCommand exited with code 1", failed: true)
        #expect(card.title == .text("Run the tests"))
        #expect(card.workingDirectory == "/work/app/agentd")
        #expect(card.command == ["pnpm test", "npm run lint"])
        #expect(card.facts == [.exitCode(1)])
        #expect(card.body == .code(lines: ["FAIL src/a.test.ts", "  expected 1"], firstLineNumber: nil))
    }

    @Test func emptyOutputBecomesAPlaceholderNotABody() {
        let card = card("bash", args: ["command": "touch x"], result: "(no output)")
        #expect(card.placeholder == .noOutput)
        #expect(card.body == .none)
        #expect(card.title == .text("touch x"))
    }

    @Test func outputPiTrimmedPointsToItsFullLog() {
        let card = card("bash", args: ["command": "cat big.log"],
                        result: "line 75\nline 76\n\n[Showing lines 75-76 of 76 (50.0KB limit). Full output: /tmp/pi-bash-1.log]")
        #expect(card.note == .outputTrimmed(skippedLines: 74, logPath: "/tmp/pi-bash-1.log"))
        #expect(card.openablePath == "/tmp/pi-bash-1.log")
        #expect(card.body == .code(lines: ["line 75", "line 76"], firstLineNumber: nil))
    }

    @Test func terminalColorsAndTabsDoNotReachTheScreen() {
        let card = card("bash", args: ["command": "node x.js"], result: "\u{1B}[90m    at run (x.js:1:2)\u{1B}[39m\nname\tvalue")
        #expect(card.body == .code(lines: ["    at run (x.js:1:2)", "name    value"], firstLineNumber: nil))
    }

    @Test func backgroundCommandsSayTheirResultComesLater() {
        let card = card("bash_async", args: ["action": "start", "command": "./setup.sh", "cwd": "/work/other", "title": "Setup"],
                        result: "Started background job 1 (running): Setup\nDo not call sleep or poll status.",
                        details: ["jobId": "1", "logPath": "/tmp/job.log"])
        #expect(card.placeholder == .runsInBackground)
        #expect(card.facts == [.background(run: nil)])
        #expect(card.body == .none)
        #expect(card.workingDirectory == "/work/other")
    }

    @Test func partialReadSaysWhichLinesOfHowManyAndNumbersFromTheOffset() {
        let card = card("read", args: ["path": "/work/app/src/Composer.tsx", "offset": 200, "limit": 3],
                        result: "a\nb\nc\n\n[711 more lines in file. Use offset=203 to continue.]")
        #expect(card.title == .text("Composer.tsx"))
        #expect(card.context == "src")
        #expect(card.facts == [.readRange(start: 200, end: 202, total: 913)])
        #expect(card.body == .code(lines: ["a", "b", "c"], firstLineNumber: 200))
    }

    @Test func imageReadShowsTheImageNotItsJSONPlaceholder() {
        let card = card("read", args: ["path": "/tmp/shot.png"],
                        result: "Read image file [image/png]\n\n{\"type\": \"image\", \"mimeType\": \"image/png\", \"omitted\": true}")
        #expect(card.body == .image(path: "/tmp/shot.png"))
        #expect(card.facts == [.image(kind: "PNG")])
    }

    @Test func editUsesPisDiffWithItsLineNumbers() {
        let diff = "      ...\n   34 import a\n-  35 old\n+  35 new\n+  36 more"
        let card = card("edit", args: ["path": "/work/app/src/p.ts", "edits": [["oldText": "old", "newText": "new\nmore"]]],
                        result: "Successfully replaced 1 block(s) in /work/app/src/p.ts.", details: ["diff": diff])
        #expect(card.facts == [.diff(added: 2, removed: 1)])
        #expect(card.body == .diff([
            .init(kind: .gap, number: "", text: ""),
            .init(kind: .context, number: "34", text: "import a"),
            .init(kind: .removed, number: "35", text: "old"),
            .init(kind: .added, number: "35", text: "new"),
            .init(kind: .added, number: "36", text: "more"),
        ]))
    }

    @Test func editSavedWithoutADiffComparesTheReplacedLines() {
        let card = card("edit", args: ["path": "/work/app/p.ts", "edits": [["oldText": "keep\nold", "newText": "keep\nnew"]]],
                        result: "Successfully replaced 1 block(s).")
        #expect(card.body == .diff([.init(kind: .removed, number: "", text: "old"), .init(kind: .added, number: "", text: "new")]))
        #expect(card.facts == [.diff(added: 1, removed: 1)])
    }

    @Test func argumentsCutAtThePreviewLimitStillNameTheCall() {
        // The session keeps 500 characters of arguments; long commands end mid-string.
        let preview = #"{"command":"cd /work/app && python3 - <<'EOF'\nimport json\n"# + String(repeating: "x", count: 480) + "..."
        let card = PickyToolCallCard.build(name: "bash", arguments: preview, result: nil, details: nil, failed: false, workingDirectory: nil)
        #expect(card.workingDirectory == "/work/app")
        #expect(card.title == .text("python3 - <<'EOF'"))
    }

    @Test func searchInOneFileNamesTheFileOnceAndKeepsLineNumbers() {
        let card = card("grep", args: ["pattern": "POST", "path": "/work/app/log.tsv"],
                        result: "log.tsv:145: POST /a\nlog.tsv:146: POST /b\n\n[100 matches limit reached. Use limit=200 for more]")
        #expect(card.title == .text("“POST”"))
        #expect(card.subject == "log.tsv")
        #expect(card.body == .matches([.init(location: "145", text: "POST /a"), .init(location: "146", text: "POST /b")]))
        #expect(card.note == .firstMatchesOnly(100))
    }

    @Test func taskListShowsWhatIsLeftFirst() {
        let card = card("todo_write", args: ["op": "patch"], result: "남은 항목 (1개)",
                        details: ["tasks": [["content": "Investigate", "status": "completed"], ["content": "Ship", "status": "in_progress"]]])
        #expect(card.title == .todoUpdated)
        #expect(card.body == .checklist([.init(status: .inProgress, text: "Ship"), .init(status: .completed, text: "Investigate")]))
        #expect(card.facts == [.progress(done: 1, total: 2)])
    }

    @Test func scriptOutputLosesTheRunnersPreamble() {
        let card = card("codemode", args: ["code": "return 1"], result: "Script completed\nWall time 0.1 seconds\nOutput:\n\ntrue",
                        details: ["calls": [["name": "mcp__creatrip__slack_send"]]])
        #expect(card.title == .script(calls: ["slack_send"]))
        #expect(card.commandIsShell == false)
        #expect(card.body == .code(lines: ["true"], firstLineNumber: nil))
    }

    @Test func webSearchListsItsSources() {
        let result = "## Query: \"swift\"\n\nSome text\nSource: Swift.org (https://www.swift.org/documentation/)\n"
        let card = card("web_search", args: ["queries": ["swift"]], result: result, details: ["queries": ["swift"], "totalResults": 4])
        #expect(card.body == .list([.init(title: "Swift.org", detail: "www.swift.org")]))
        #expect(card.facts == [.results(4)])
    }

    @Test func subagentRunNamesItsRoleAndTaskWhileABatchKeepsItsCommand() {
        let run = card("subagent", args: ["command": "subagent run worker --main -- \"Fix the build\""],
                       result: "Started async subagent run #3 (worker). Do not poll.", details: ["launches": [["agent": "worker", "runId": 3]]])
        #expect(run.title == .text("Fix the build"))
        #expect(run.subject == "worker")
        #expect(run.facts == [.background(run: 3)])
        let batch = card("subagent", args: ["command": "subagent batch --agent verifier --task \"run pnpm ct -- help\""],
                         result: "Started async subagent run #4 (verifier).")
        #expect(batch.command == ["subagent batch --agent verifier --task \"run pnpm ct -- help\""])
        #expect(batch.title == .text("subagent batch --agent verifier --task \"run pnpm ct -- help\""))
    }

    @Test func notesWrittenForTheModelAreLeftOut() {
        let card = card("Task", args: ["title": "Estimate costs"],
                        result: "task-1 queued\nAccepted. The result will arrive automatically as a later message; do not poll.")
        #expect(card.body == .prose(["task-1 queued"]))
    }
}
