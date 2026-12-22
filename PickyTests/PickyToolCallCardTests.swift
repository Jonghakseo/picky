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

        // Pi 1.11 names the file in the line, and a folder may be called `image`.
        let named = self.card("read", args: ["path": "assets/image/logo.webp"],
                              result: "Read image file assets/image/logo.webp [image/webp]")
        #expect(named.body == .image(path: "assets/image/logo.webp"))
        #expect(named.facts == [.image(kind: "WEBP")])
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
                        details: ["calls": [["name": "mcp__orbitlab__slack_send"]]])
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
    @Test func readPiCutShortSaysWhichLinesItShowsOfHowMany() {
        for notice in ["[Showing lines 1-2 of 5000. Use offset=3 to continue.]",
                       "[Showing lines 1-2 of 5000 (50.0KB limit). Use offset=3 to continue.]"] {
            let card = card("read", args: ["path": "/work/app/big.ts"], result: "a\nb\n\n" + notice)
            #expect(card.facts == [.readRange(start: 1, end: 2, total: 5000)])
            #expect(card.body == .code(lines: ["a", "b"], firstLineNumber: 1))
        }
    }

    @Test func failedReadShowsTheReasonNotALineOfTheFile() {
        let missing = card("read", args: ["path": "/work/app/x.ts"],
                           result: "ENOENT: no such file or directory, access '/work/app/x.ts'", failed: true)
        #expect(missing.body == .prose(["ENOENT: no such file or directory, access '/work/app/x.ts'"]))
        #expect(missing.facts == [.failed])
        let pastEnd = card("read", args: ["path": "/work/app/x.ts", "offset": 900],
                           result: "Offset 900 is beyond end of file (12 lines total)", failed: true)
        #expect(pastEnd.facts == [.failed])
        let empty = card("read", args: ["path": "/work/app/empty.ts"], result: "")
        #expect(empty.facts == [.lines(0)])
        #expect(empty.body == .none)
    }

    @Test func failedCommandReadsItsExitCodeAfterPisTrimmedOutputNotice() {
        let card = card("bash", args: ["command": "pnpm test"],
                        result: "out 3\nout 4\n\n[Showing lines 3-4 of 4. Full output: /tmp/pi-bash-2.log]\n\nCommand exited with code 2",
                        failed: true)
        #expect(card.facts == [.exitCode(2)])
        #expect(card.note == .outputTrimmed(skippedLines: 2, logPath: "/tmp/pi-bash-2.log"))
        #expect(card.body == .code(lines: ["out 3", "out 4"], firstLineNumber: nil))
        let oneLongLine = self.card("bash", args: ["command": "cat min.js"],
                                    result: "xyz\n\n[Showing last 50.0KB of line 7 (line is 80.0KB). Full output: /tmp/pi-bash-3.log]")
        #expect(oneLongLine.note == .outputTrimmed(skippedLines: 6, logPath: "/tmp/pi-bash-3.log"))
        #expect(oneLongLine.body == .code(lines: ["xyz"], firstLineNumber: nil))
    }

    @Test func listCapsAndEmptyFoldersAreSaidNotListed() {
        let grep = card("grep", args: ["pattern": "x", "path": "/work/app/src"], result: "a.ts:1: x\n\n[50.0KB limit reached]")
        #expect(grep.note == nil)
        #expect(grep.body == .matches([.init(location: "1", text: "x")]))
        #expect(grep.subject == "src/a.ts", "A folder search whose matches are all in one file names that file")
        let find = card("find", args: ["pattern": "*.ts"],
                        result: "a.ts\nb.ts\n\n[1000 results limit reached. Use limit=2000 for more, or refine pattern. 50.0KB limit reached]")
        #expect(find.note == .firstMatchesOnly(1000))
        #expect(find.facts == [.items(2)])
        let ls = card("ls", args: ["path": "/work/app"], result: "a/\nb.ts\n\n[500 entries limit reached. Use limit=1000 for more]")
        #expect(ls.facts == [.items(2)])
        #expect(ls.note == .firstItemsOnly(500))
        let empty = card("ls", args: ["path": "/work/app/empty"], result: "(empty directory)")
        #expect(empty.placeholder == .emptyFolder)
        #expect(empty.facts.isEmpty)
        #expect(empty.body == .none)
    }

    @Test func commandFromTheComposerReadsItsStatusPrefix() {
        let build = { (result: String) in
            PickyToolCallCard.build(name: "bash", arguments: "$ ls", result: result, details: nil, failed: false, workingDirectory: "/work/app")
        }
        #expect(build("ok: a\nb").body == .code(lines: ["a", "b"], firstLineNumber: nil))
        #expect(build("ok: a\nb").facts == [.lines(2)])
        #expect(build("exit 2: boom").facts == [.exitCode(2)])
        #expect(build("exit 2: boom").body == .code(lines: ["boom"], firstLineNumber: nil))
        #expect(build("ok").placeholder == .noOutput)
        #expect(build("cancelled").facts == [.aborted])
        #expect(build("ok").command == ["ls"])
    }

    @Test func failedEditShowsWhyInsteadOfADiffThatWasNotApplied() {
        let card = card("edit", args: ["path": "/work/app/p.ts", "edits": [["oldText": "old", "newText": "new"]]],
                        result: "Could not find the exact text in /work/app/p.ts. The old text must match exactly.", failed: true)
        #expect(card.body == .prose(["Could not find the exact text in /work/app/p.ts. The old text must match exactly."]))
        #expect(card.facts == [.failed])
    }

    @Test func searchRowsSplitAtTheFileEvenWhenTheTextOrTheNameLooksLikeALineNumber() {
        let times = card("grep", args: ["pattern": "start", "path": "/work/app"],
                         result: "log.txt:8: start\nlog.txt-9- at 10:30:00 ok\nlog.txt-10- at 10:30: done")
        #expect(times.body == .matches([
            .init(location: "8", text: "start"), .init(location: "9", text: "at 10:30:00 ok"), .init(location: "10", text: "at 10:30: done"),
        ]))
        #expect(times.facts == [.matches(1)])
        let dated = card("grep", args: ["pattern": "y", "path": "/work/app/notes"],
                         result: "2026-11-26-notes.md-3- intro\na.md:1: y\n2026-11-26-notes.md:4: y")
        #expect(dated.body == .matches([
            .init(location: "2026-11-26-notes.md:3", text: "intro"), .init(location: "a.md:1", text: "y"),
            .init(location: "2026-11-26-notes.md:4", text: "y"),
        ]))
        #expect(dated.facts == [.matches(2)])
        let oneFile = card("grep", args: ["pattern": "y", "path": "/work/app/2026-11-26-notes.md"],
                           result: "2026-11-26-notes.md-3- intro\n2026-11-26-notes.md:4: y")
        #expect(oneFile.body == .matches([.init(location: "3", text: "intro"), .init(location: "4", text: "y")]))
        #expect(oneFile.subject == "2026-11-26-notes.md")
    }

    @Test func backgroundCommandThatFinishedInsideTheWaitShowsItsOutputAndExitCode() {
        let done = card("bash", args: ["command": "pnpm lint", "runInBackground": true],
                        result: "[b3] succeeded (exit 0) in 1.2s\nall clean\nLog: /tmp/jobs/b3.log",
                        details: ["jobId": "b3", "status": "succeeded", "exitCode": 0, "logPath": "/tmp/jobs/b3.log"])
        #expect(done.placeholder == nil)
        #expect(done.body == .code(lines: ["all clean"], firstLineNumber: nil))
        #expect(done.facts == [.lines(1)])
        #expect(done.openablePath == "/tmp/jobs/b3.log")
        let failed = card("bash", args: ["command": "sed -i s/a/b/ x", "runInBackground": true],
                          result: "[b4] failed (exit 1) in 80ms\n(showing the last 200 of 900 lines; read the log below for the full output)\n"
                              + "sed: 1: \"x\": invalid command code x\n\n[macOS hint] Use sed -i ''.\nLog: /tmp/jobs/b4.log",
                          details: ["jobId": "b4", "status": "failed", "exitCode": 1, "logPath": "/tmp/jobs/b4.log"])
        #expect(failed.facts == [.exitCode(1)])
        #expect(failed.body == .code(lines: ["sed: 1: \"x\": invalid command code x"], firstLineNumber: nil))
        #expect(failed.note == .outputTrimmed(skippedLines: 700, logPath: "/tmp/jobs/b4.log"))
        // Without details (the call list's preview) the job line alone says it finished.
        let preview = card("bash", args: ["command": "pnpm lint", "runInBackground": true], result: "[b5] killed in 3.0s\n(no output)\nLog: /tmp/b5.log")
        #expect(preview.facts == [.aborted])
        #expect(preview.placeholder == .noOutput)
        let running = card("bash", args: ["command": "pnpm dev", "runInBackground": true],
                           result: "Started background job b6 (running) and is still running after 10s: dev\nLog: /tmp/b6.log\nThe result arrives automatically; do not sleep or poll.",
                           details: ["jobId": "b6", "status": "running", "logPath": "/tmp/b6.log"])
        #expect(running.placeholder == .runsInBackground)
        #expect(running.facts == [.background(run: nil)])
    }

    @Test func commandStatusLinesComeOffTheEndInAnyOrder() {
        let timedOut = card("bash", args: ["command": "pnpm e2e"],
                            result: "step 1\n\n[Showing lines 2-3 of 3. Full output: /tmp/pi-bash-9.log]\n\nCommand timed out after 30 seconds. "
                                + "The shell exited with code 0 after 2 seconds, but background processes it started kept writing output until the timeout.",
                            details: ["fullOutputPath": "/tmp/pi-bash-9-full.log"], failed: true)
        #expect(timedOut.facts == [.timedOut(seconds: 30)])
        #expect(timedOut.body == .code(lines: ["step 1"], firstLineNumber: nil))
        #expect(timedOut.note == .outputTrimmed(skippedLines: 1, logPath: "/tmp/pi-bash-9-full.log"))
        let hinted = card("bash", args: ["command": "date -d yesterday"],
                          result: "date: illegal option -- d\n\nCommand exited with code 1\n\n[macOS hint] BSD date has no -d: use date -v-1d.",
                          failed: true)
        #expect(hinted.facts == [.exitCode(1)])
        #expect(hinted.body == .code(lines: ["date: illegal option -- d"], firstLineNumber: nil))
        let terminated = card("bash", args: ["command": "./server"], result: "booting\n\nCommand terminated without an exit code", failed: true)
        #expect(terminated.facts == [.failed])
        #expect(terminated.body == .code(lines: ["booting"], firstLineNumber: nil))
    }

    @Test func readFromALineTooLongToShowSaysSoInsteadOfShowingPisNoteAsLineOne() {
        let card = card("read", args: ["path": "/work/app/dist/min.js", "offset": 4],
                        result: "[Line 4 is 2.3MB, exceeds 50.0KB limit. Use bash: sed -n '4p' /work/app/dist/min.js | head -c 51200]")
        #expect(card.note == .lineTooLong(line: 4))
        #expect(card.body == .none)
        #expect(card.facts.isEmpty)
    }

    @Test func readStillRunningWithoutAPreviewStatesNoLineCount() {
        let card = card("read", args: ["path": "/work/app/a.ts"], result: nil)
        #expect(card.facts.isEmpty)
        #expect(card.body == .none)
    }

    @Test func failedWriteShowsWhyInsteadOfTheContentItDidNotWrite() {
        let card = card("write", args: ["path": "/etc/hosts", "content": "127.0.0.1 x"],
                        result: "EACCES: permission denied, open '/etc/hosts'", failed: true)
        #expect(card.body == .prose(["EACCES: permission denied, open '/etc/hosts'"]))
        #expect(card.facts == [.failed])
    }

    @Test func relativeCdIsTakenFromTheSessionFolder() {
        let card = card("bash", args: ["command": "cd agentd && pnpm test"], result: "ok")
        #expect(card.workingDirectory == "/work/app/agentd")
        #expect(card.command == ["pnpm test"])
    }

    @MainActor
    @Test func answeredQuestionShowsTheAnswersFromTheStructuredResultTheDaemonSends() async {
        let tool = PickyToolActivity(
            toolCallId: "q1", name: "ask_user_question", status: "succeeded",
            argsPreview: #"{"questions":[{"id":"scope","type":"radio","question":"Which scope?"}]}"#,
            resultPreview: "| scope | Repo |"
        )
        let result = PickyToolHistoryDetailModel(toolName: "ask_user_question") { part, _ in
            PickyToolHistoryDetailResult(
                sessionId: "s", requestId: "r", toolCallId: "q1", expectedSessionFile: "/tmp/s.jsonl", part: part, status: .ready,
                text: part == .result ? "| scope | Repo |" : #"{"questions":[{"id":"scope","type":"radio","question":"Which scope?"}]}"#,
                structuredResult: part == .result ? #"{"value":{"scope":"Repo"},"cancelled":false}"# : nil
            )
        }
        let arguments = PickyToolHistoryDetailModel(toolName: "ask_user_question") { part, _ in
            PickyToolHistoryDetailResult(sessionId: "s", requestId: "r", toolCallId: "q1", expectedSessionFile: "/tmp/s.jsonl",
                                         part: part, status: .ready,
                                         text: #"{"questions":[{"id":"scope","type":"radio","question":"Which scope?"}]}"#)
        }
        await result.load(part: .result).value
        await arguments.load(part: .arguments).value
        let input = PickyToolCallCardInput(tool: tool, entry: PickyToolHistoryRenderer.entry(from: tool, index: 0),
                                           result: result, arguments: arguments, workingDirectory: nil)
        let card = PickyToolCallCard.build(name: input.name, arguments: input.arguments, result: input.result,
                                           details: input.details, failed: input.failed, workingDirectory: nil)
        #expect(card.body == .answers([.init(question: "Which scope?", answer: "Repo")]))
        #expect(card.facts == [.answers(1)])
    }
}
