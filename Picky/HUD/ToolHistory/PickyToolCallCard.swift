//
//  PickyToolCallCard.swift
//  Picky
//
//  What one tool call shows in the conversation's call list and in the tool
//  call side panel. Built from the call's arguments, the text Pi gave the
//  model, and the UI facts Pi recorded beside it. The text carries notes meant
//  for the model ("Command exited with code 1", "Use offset=… to continue",
//  "Do not poll"); they become facts here instead of being shown verbatim.
//  Holds meaning, not wording: `PickyToolCallCardText` turns it into copy.
//

import Foundation

struct PickyToolCallCard: Equatable {
    enum Icon: String, Equatable {
        case terminal, read, image, edit, write, search, folder, checklist, code, agent, question, web, memory, tool
    }

    enum Title: Equatable {
        /// Content of the call itself: a command's title, a file name, a query.
        case text(String)
        case todoUpdated
        case script(calls: [String])
        case question
    }

    /// Short facts shown at the end of the panel's fact line.
    enum Fact: Equatable {
        case exitCode(Int)
        case aborted
        /// `seconds` is the limit the command ran into, when Pi said it.
        case timedOut(seconds: Int?)
        case failed
        case lines(Int)
        case readRange(start: Int, end: Int, total: Int?)
        case image(kind: String)
        case background(run: Int?)
        case matches(Int)
        case items(Int)
        case progress(done: Int, total: Int)
        case diff(added: Int, removed: Int)
        case answers(Int)
        case results(Int)
    }

    /// What stands in for a body that has nothing to show.
    enum Placeholder: Equatable {
        case noOutput
        case noMatches
        case runsInBackground
        case dismissed
        case emptyFolder
    }

    enum Note: Equatable {
        /// Pi kept only the end of the output; the rest is in a log file.
        case outputTrimmed(skippedLines: Int, logPath: String?)
        case firstMatchesOnly(Int)
        /// A folder listing stopped at its entry limit.
        case firstItemsOnly(Int)
        /// The line a read started at is too long to show; Pi sent no text for it.
        case lineTooLong(line: Int)
    }

    enum Body: Equatable {
        case none
        case code(lines: [String], firstLineNumber: Int?)
        case prose([String])
        case diff([DiffLine])
        case image(path: String)
        case checklist([ChecklistItem])
        case answers([Answer])
        case list([ListItem])
        case matches([Match])
    }

    struct DiffLine: Equatable {
        enum Kind: Equatable { case context, added, removed, gap }
        let kind: Kind
        let number: String
        let text: String
    }

    struct ChecklistItem: Equatable {
        enum Status: Equatable { case pending, inProgress, completed }
        let status: Status
        let text: String
    }

    struct Answer: Equatable { let question: String; let answer: String }
    struct ListItem: Equatable { let title: String; let detail: String? }
    struct Match: Equatable { let location: String; let text: String }

    var icon: Icon = .tool
    var title: Title = .text("")
    /// Where the call ran or what it touched, shown dim beside the title in the list.
    var context: String?
    /// Folder the command ran in, with the home folder written as `~`.
    var workingDirectory: String?
    /// The file, path, or query the panel names above the body.
    var subject: String?
    var subjectIsCode = true
    /// A command or script, one element per line.
    var command: [String] = []
    var commandIsShell = true
    var facts: [Fact] = []
    var placeholder: Placeholder?
    var body: Body = .none
    var note: Note?
    /// A file the panel can open: the file that was read or written, or the full output log.
    var openablePath: String?
    var failed = false
}

extension PickyToolCallCard {
    static func build(
        name: String,
        arguments argumentsJSON: String?,
        result rawResult: String?,
        details detailsJSON: String?,
        failed: Bool,
        workingDirectory sessionDirectory: String?
    ) -> PickyToolCallCard {
        let call = ToolCall(
            name: name.lowercased(),
            argumentsJSON: argumentsJSON,
            rawResult: rawResult,
            args: jsonObject(argumentsJSON),
            details: jsonObject(detailsJSON),
            failed: failed,
            sessionDirectory: sessionDirectory
        )
        let text = clean(rawResult ?? "")
        var card = PickyToolCallCard()
        card.failed = failed

        switch call.name {
        case "bash", "bash_async": fillBash(&card, call, text)
        case "read": fillRead(&card, call, text)
        case "edit": fillEdit(&card, call, text)
        case "write": fillWrite(&card, call, text)
        case "grep", "find", "ls": fillSearch(&card, call, text)
        case "todo_write", "todowrite": fillTodo(&card, call, text)
        case "codemode": fillCodemode(&card, call, text)
        case "subagent": fillSubagent(&card, call, text)
        case "ask_user_question": fillQuestion(&card, call, text)
        case "web_search": fillWebSearch(&card, call, text)
        case "memory_recall": fillMemoryRecall(&card, call, text, name: name)
        default:
            let summary = call.args.keys.sorted().compactMap { call.args[$0] as? String }.first.map { firstLine($0) }
            card.title = .text(summary ?? name)
            card.context = summary == nil ? nil : name
            let lines = trimmedLines(stripModelNotes(text))
            card.body = lines.isEmpty ? .none : .prose(lines)
            if lines.isEmpty { card.placeholder = .noOutput }
            if failed { card.facts = [.failed] }
        }
        if case let .text(value) = card.title, value.isEmpty { card.title = .text(name) }
        return card
    }

    /// One call's inputs, parsed once and shared by the per-tool builders below.
    private struct ToolCall {
        /// Lowercased tool name.
        let name: String
        let argumentsJSON: String?
        let rawResult: String?
        let args: [String: Any]
        let details: [String: Any]
        let failed: Bool
        let sessionDirectory: String?

        /// Previews stop at 500 characters, mid-JSON; the head of a string value still reads.
        func string(_ key: String) -> String? {
            let value = args[key] as? String
                ?? (args.isEmpty ? PickyToolHistoryRenderer.recoverStringValue(from: argumentsJSON, key: key) : nil)
            return value.flatMap { $0.isEmpty ? nil : $0 }
        }
    }

    // MARK: Per-tool builders

    private static func fillBash(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        var text = text
        let details = call.details
        card.icon = .terminal
        // A command the user ran from the composer is previewed as `$ command`, not JSON.
        let userCommand = call.argumentsJSON.flatMap { $0.hasPrefix("$ ") ? String($0.dropFirst(2)) : nil }
        let (directory, command) = splitLeadingCd(call.string("command") ?? userCommand ?? "")
        card.workingDirectory = (directory.map { resolve($0, against: call.sessionDirectory) } ?? call.string("cwd") ?? call.sessionDirectory)
            .map { homeRelative($0) }
        card.command = command.components(separatedBy: "\n")
        card.title = .text(firstLine(call.string("title") ?? command))
        // `runInBackground` returns the finished job inline when it ends inside the sync window.
        let finishedJob = text.prefixMatch(
            of: #/\[[^\]\n]+\] (succeeded|failed|timed_out|killed|shutdown)(?: \(exit (-?\d+)\))? in [^\n]*\n?/#
        )
        let jobStatus = (details["status"] as? String) ?? finishedJob.map { String($0.output.1) }
        let runsInBackground = call.name == "bash_async" || text.hasPrefix("Started background job")
            || text.hasPrefix("Command is still running after") || details["jobId"] != nil
        if runsInBackground, finishedJob == nil, jobStatus.map({ ["queued", "running"].contains($0) }) ?? true {
            card.facts = [.background(run: nil)]
            card.placeholder = .runsInBackground
            card.openablePath = details["logPath"] as? String
            return
        }
        var exitCode = details["exitCode"] as? Int
        var aborted = false
        var timedOut = false
        var timeoutSeconds: Int?
        var failedWithoutExitCode = false
        if let finishedJob {
            exitCode = exitCode ?? finishedJob.output.2.flatMap { Int($0) }
            switch jobStatus {
            case "timed_out": timedOut = true
            case "killed", "shutdown": aborted = true
            case "failed": failedWithoutExitCode = true
            default: break
            }
            text.removeSubrange(finishedJob.range)
            var logPath = details["logPath"] as? String
            if let match = text.firstMatch(of: #/\n*Log: ([^\n]+)\s*$/#) {
                logPath = logPath ?? String(match.output.1)
                text.removeSubrange(match.range)
            }
            if let match = text.prefixMatch(of: #/\((showing the last (\d+) of (\d+) lines)?[^\n]*read the log below for the full output\)\n?/#) {
                if let shown = match.output.2.flatMap({ Int($0) }), let total = match.output.3.flatMap({ Int($0) }) {
                    card.note = .outputTrimmed(skippedLines: max(0, total - shown), logPath: logPath)
                }
                text.removeSubrange(match.range)
            }
            card.openablePath = logPath
        }
        // A command run from the composer is previewed as `ok: output`, `exit 2: output`, or `cancelled`.
        if userCommand != nil, let match = text.prefixMatch(of: #/(ok|exit (-?\d+)|cancelled)(?::[ ]?|\s*$)/#) {
            if let code = match.output.2 { exitCode = exitCode ?? Int(code) }
            aborted = match.output.1 == "cancelled"
            text.removeSubrange(match.range)
        }
        // Pi appends its status after the trimmed-output notice, and enhanced bash a
        // `[macOS hint]` after that, so the trailing status lines come off first.
        while true {
            if let match = text.firstMatch(of: #/\n*\[macOS hint\][^\n]*\s*$/#) {
                text.removeSubrange(match.range)
            } else if let match = text.firstMatch(of: #/\n*Command exited with code (-?\d+)\s*$/#) {
                exitCode = exitCode ?? Int(match.output.1)
                text.removeSubrange(match.range)
            } else if let match = text.firstMatch(of: #/\n*Command aborted\s*$/#) {
                text.removeSubrange(match.range)
                aborted = true
            } else if let match = text.firstMatch(of: #/\n*Command timed out after (\d+) seconds[^\n]*\s*$/#) {
                timedOut = true
                timeoutSeconds = Int(match.output.1)
                text.removeSubrange(match.range)
            } else if let match = text.firstMatch(of: #/\n*Command terminated without an exit code\s*$/#) {
                failedWithoutExitCode = true
                text.removeSubrange(match.range)
            } else {
                break
            }
        }
        if let match = text.firstMatch(
            of: #/\n*\[Showing (?:lines (\d+)-\d+ of \d+|last [^\]]*? of line (\d+))[^\]]*?(?:Full output: ([^\]]+))?\]\s*$/#
        ) {
            let firstShown = (match.output.1 ?? match.output.2).flatMap { Int($0) } ?? 1
            let path = (details["fullOutputPath"] as? String)
                ?? match.output.3.map { String($0).trimmingCharacters(in: .whitespaces) }
            text.removeSubrange(match.range)
            card.note = .outputTrimmed(skippedLines: max(0, firstShown - 1), logPath: path)
            if let path { card.openablePath = path }
        }
        let lines = trimmedLines(text)
        if lines.isEmpty || lines == ["(no output)"] {
            card.placeholder = .noOutput
        } else {
            card.body = .code(lines: lines, firstLineNumber: nil)
        }
        if timedOut {
            card.facts = [.timedOut(seconds: timeoutSeconds)]
        } else if aborted {
            card.facts = [.aborted]
        } else if let exitCode, exitCode != 0 {
            card.facts = [.exitCode(exitCode)]
        } else if call.failed || failedWithoutExitCode {
            card.facts = [.failed]
        } else if case let .code(lines, _) = card.body {
            card.facts = [.lines(lines.count)]
        }
    }

    /// Title, folder, and openable path shared by `read`, `edit`, and `write`.
    private static func fillFileHeader(_ card: inout PickyToolCallCard, path: String, _ call: ToolCall) {
        card.title = .text(fileName(path))
        card.context = directory(of: path, relativeTo: call.sessionDirectory)
        card.subject = displayPath(path, relativeTo: call.sessionDirectory)
        card.openablePath = path
    }

    /// A failed file call shows the reason Pi gave, not file content that was never read or written.
    private static func fillFailureReason(_ card: inout PickyToolCallCard, _ text: String) {
        card.facts = [.failed]
        let lines = trimmedLines(text)
        card.body = lines.isEmpty ? .none : .prose(lines)
    }

    private static func fillRead(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        var text = text
        card.icon = .read
        let path = call.string("path") ?? ""
        fillFileHeader(&card, path: path, call)
        if text.contains("\"type\": \"image\"") || text.hasPrefix("Read image file") {
            // `Read image file assets/image/a.png [image/png]` (Pi 1.11 names the file): the type is the bracketed one.
            let kind = (text.firstMatch(of: #/\[image\/([A-Za-z0-9+.-]+)\]/#) ?? text.firstMatch(of: #/image\/([A-Za-z0-9+.-]+)/#))
                .map { String($0.output.1).uppercased() } ?? ""
            card.icon = .image
            card.body = .image(path: path)
            card.facts = [.image(kind: kind)]
            return
        }
        if call.failed {
            // `ENOENT: …` or `Offset 900 is beyond end of file`: the reason, not line 1 of the file.
            fillFailureReason(&card, text)
            return
        }
        var start = (call.args["offset"] as? Int).map { max(1, $0) } ?? 1
        // A first line over Pi's byte limit comes back as a note to the model and no text.
        if let match = text.firstMatch(of: #/^\s*\[Line (\d+) is [^\]\n]*exceeds [^\]\n]*limit[^\]\n]*\]\s*$/#) {
            card.note = .lineTooLong(line: Int(match.output.1) ?? start)
            return
        }
        var end: Int?
        var total: Int?
        if let match = text.firstMatch(of: #/\n*\[Showing lines (\d+)-(\d+) of (\d+)[^\]]*\]\s*$/#) {
            start = Int(match.output.1) ?? start
            end = Int(match.output.2)
            total = Int(match.output.3)
            text.removeSubrange(match.range)
        } else if let match = text.firstMatch(of: #/\n*\[(\d+) more lines in file\. Use offset=(\d+) to continue\.\]\s*$/#) {
            total = (Int(match.output.2) ?? 1) - 1 + (Int(match.output.1) ?? 0)
            text.removeSubrange(match.range)
        }
        let lines = trimmedTrailing(text)
        if lines.isEmpty {
            // No result yet (a read still running) says nothing; an empty original is an empty file.
            if call.rawResult != nil { card.facts = [.lines(0)] }
            return
        }
        card.body = .code(lines: lines, firstLineNumber: start)
        card.facts = [.readRange(start: start, end: end ?? start + lines.count - 1, total: total)]
    }

    private static func fillEdit(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        card.icon = .edit
        fillFileHeader(&card, path: call.string("path") ?? "", call)
        if call.failed {
            // `Could not find the exact text…`: nothing changed, so no diff is shown as if it had.
            fillFailureReason(&card, text)
            return
        }
        var lines = (call.details["diff"] as? String).map { parseDiff($0) } ?? []
        if lines.isEmpty { lines = diffFromEdits(call.args) }
        card.body = lines.isEmpty ? .none : .diff(lines)
        card.facts = [.diff(
            added: lines.filter { $0.kind == .added }.count,
            removed: lines.filter { $0.kind == .removed }.count
        )]
    }

    private static func fillWrite(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        card.icon = .write
        fillFileHeader(&card, path: call.string("path") ?? "", call)
        if call.failed {
            // `EACCES: …`: nothing was written, so the content is not shown as if it had been.
            fillFailureReason(&card, text)
            return
        }
        let lines = trimmedTrailing(clean(call.string("content") ?? ""))
        card.body = .code(lines: lines, firstLineNumber: 1)
        card.facts = [.lines(lines.count)]
    }

    private static func fillSearch(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        var text = text
        let isList = call.name == "ls"
        card.icon = isList ? .folder : .search
        let path = call.string("path") ?? call.sessionDirectory ?? ""
        if isList {
            card.title = .text(displayPath(path, relativeTo: call.sessionDirectory))
        } else {
            card.title = .text("“\(firstLine(call.string("pattern") ?? ""))”")
            card.subject = displayPath(path, relativeTo: call.sessionDirectory)
        }
        // Pi ends a capped list with one bracket of notices joined by ". ".
        if let match = text.firstMatch(of: #/\n*\[([^\]\n]*(?:limit reached|Some lines truncated)[^\]\n]*)\]\s*$/#) {
            if let limit = match.output.1.firstMatch(of: #/(\d+) (?:matches|results) limit reached/#) {
                card.note = .firstMatchesOnly(Int(limit.output.1) ?? 0)
            } else if let limit = match.output.1.firstMatch(of: #/(\d+) entries limit reached/#) {
                card.note = .firstItemsOnly(Int(limit.output.1) ?? 0)
            }
            text.removeSubrange(match.range)
        }
        let lines = trimmedLines(text)
        if isList, lines == ["(empty directory)"] {
            card.placeholder = .emptyFolder
        } else if lines.isEmpty || lines.first?.hasPrefix("No matches") == true || lines.first?.hasPrefix("No files") == true {
            card.placeholder = .noMatches
        } else if call.name == "grep" {
            let grouped = groupedMatches(lines, searchPath: call.string("path"))
            card.body = .matches(grouped.matches)
            card.facts = [.matches(grouped.count)]
            // Rows then carry only line numbers, so a folder search names its one file above them.
            if let file = grouped.file, file != fileName(path), !path.isEmpty {
                card.subject = displayPath((path as NSString).appendingPathComponent(file), relativeTo: call.sessionDirectory)
            }
        } else {
            card.body = .code(lines: lines, firstLineNumber: nil)
            card.facts = [.items(lines.count)]
        }
    }

    private static func fillTodo(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        card.icon = .checklist
        card.title = .todoUpdated
        let tasks = (call.details["tasks"] as? [[String: Any]]) ?? []
        let items = tasks.map { task in
            ChecklistItem(status: checklistStatus(task["status"] as? String), text: (task["content"] as? String) ?? "")
        }
        // Unfinished work first: the list is read for what is left.
        let ordered = items.filter { $0.status != .completed } + items.filter { $0.status == .completed }
        if ordered.isEmpty {
            card.body = .prose(trimmedLines(text))
        } else {
            card.body = .checklist(ordered)
            card.facts = [.progress(done: items.count - items.filter { $0.status != .completed }.count, total: items.count)]
        }
    }

    private static func fillCodemode(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        var text = text
        card.icon = .code
        let calls = ((call.details["calls"] as? [[String: Any]]) ?? []).compactMap { $0["name"] as? String }.map { shortToolName($0) }
        card.title = .script(calls: calls)
        card.command = (call.string("code") ?? "").components(separatedBy: "\n")
        card.commandIsShell = false
        if let match = text.firstMatch(of: #/^Script (?:completed|failed)\s*\nWall time [^\n]*\n(?:Output:\s*\n)?/#) {
            text.removeSubrange(match.range)
        }
        text = text.replacingOccurrences(of: "Script error:\n", with: "")
        text = text.replacingOccurrences(of: "No tool calls were made.", with: "")
        let lines = trimmedLines(text)
        if lines.isEmpty {
            card.placeholder = .noOutput
        } else {
            card.body = .code(lines: lines, firstLineNumber: nil)
            card.facts = call.failed ? [.failed] : [.lines(lines.count)]
        }
    }

    private static func fillSubagent(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        card.icon = .agent
        let command = call.string("command") ?? ""
        let launch = (call.details["launches"] as? [[String: Any]])?.first
        let agent = launch?["agent"] as? String ?? command.firstMatch(of: #/\brun\s+([A-Za-z0-9_-]+)/#).map { String($0.output.1) }
        // Only `run <role> -- <task>` has one task; a batch or a control command is shown as written.
        let task = command.firstMatch(of: #/^\s*(?:subagent\s+)?run\s+\S+[^\n]*?\s--\s([\s\S]*)$/#)
            .map { String($0.output.1).trimmingCharacters(in: CharacterSet(charactersIn: "\"' \n")) }
        card.title = .text(firstLine(task ?? command))
        card.context = agent
        card.subject = agent
        card.subjectIsCode = false
        if task == nil { card.command = command.components(separatedBy: "\n") }
        if let run = launch?["runId"] as? Int ?? text.firstMatch(of: #/run #(\d+)/#).flatMap({ Int($0.output.1) }) {
            card.facts = [.background(run: run)]
        }
        let body = trimmedLines(task ?? stripModelNotes(text).replacing(#/Started async subagent run #\d+[^\n]*/#, with: ""))
        card.body = body.isEmpty ? .none : .prose(body)
    }

    private static func fillQuestion(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        card.icon = .question
        card.title = call.string("title").map { .text(firstLine($0)) } ?? .question
        let questions = (call.args["questions"] as? [[String: Any]]) ?? []
        if call.details["cancelled"] as? Bool == true || text.contains("dismissed without a submitted answer") {
            card.placeholder = .dismissed
            return
        }
        let value = (call.details["value"] as? [String: Any]) ?? [:]
        let answers: [Answer] = questions.compactMap { question in
            guard let id = question["id"] as? String, let answer = value[id] else { return nil }
            let label = (question["question"] as? String) ?? (question["prompt"] as? String) ?? id
            let shown = (answer as? [String])?.joined(separator: ", ") ?? "\(answer)"
            return Answer(question: label, answer: shown)
        }
        if answers.isEmpty {
            card.body = .prose(trimmedLines(text))
        } else {
            card.body = .answers(answers)
            card.facts = [.answers(answers.count)]
        }
    }

    private static func fillWebSearch(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String) {
        card.icon = .web
        let queries = (call.details["queries"] as? [String]) ?? (call.args["queries"] as? [String]) ?? [call.string("query") ?? ""]
        card.title = .text(firstLine(queries.first ?? ""))
        card.subject = queries.map { "“\($0)”" }.joined(separator: "  ")
        card.subjectIsCode = false
        let sources = text.components(separatedBy: "\n").compactMap { line -> ListItem? in
            guard let match = line.firstMatch(of: #/^Source:\s*(.*?)\s*\((https?:\/\/[^\/)\s]+)[^)]*\)\s*$/#) else { return nil }
            let host = String(match.output.2).replacingOccurrences(of: #"^https?://"#, with: "", options: .regularExpression)
            return ListItem(title: String(match.output.1), detail: host)
        }
        card.body = sources.isEmpty ? .prose(trimmedLines(stripModelNotes(text))) : .list(sources)
        card.facts = [.results((call.details["totalResults"] as? Int) ?? sources.count)]
    }

    private static func fillMemoryRecall(_ card: inout PickyToolCallCard, _ call: ToolCall, _ text: String, name: String) {
        card.icon = .memory
        card.title = .text(call.string("query").map { "“\(firstLine($0))”" } ?? call.string("id") ?? name)
        let matches = (call.details["matches"] as? [[String: Any]]) ?? []
        if matches.isEmpty {
            card.body = .prose(trimmedLines(stripModelNotes(text)))
        } else {
            card.body = .list(matches.map { match in
                let scope = [match["scope"] as? String, match["topic"] as? String].compactMap { $0 }.joined(separator: " · ")
                return ListItem(title: (match["title"] as? String) ?? "", detail: scope.isEmpty ? nil : scope)
            })
            card.facts = [.items(matches.count)]
        }
    }

    // MARK: Text cleanup

    /// Removes what never reads as output: terminal color codes, tabs that
    /// break column alignment in a proportional row, and the AGENTS.md block a
    /// dynamic-scope extension appends to some results.
    static func clean(_ text: String) -> String {
        var text = text.replacing(#/<!--PI_DYNAMIC_SCOPE_START-->[\s\S]*?<!--PI_DYNAMIC_SCOPE_END-->/#, with: "")
        text = text.replacingOccurrences(of: "<!--PI_DYNAMIC_SCOPE_END-->", with: "")
        text = text.replacing(#/\u{1B}\[[0-9;?]*[ -\/]*[@-~]/#, with: "")
        return text.replacingOccurrences(of: "\t", with: "    ")
    }

    /// Drops lines written to steer the model, not to inform the user.
    static func stripModelNotes(_ text: String) -> String {
        text.components(separatedBy: "\n").filter { line in
            !line.contains(#/^\s*(?:Use \w+ with |Use page:|Continue reading with)|(?i:do not (?:call sleep|poll))|The result will arrive automatically|If you have not told the user/#)
        }.joined(separator: "\n")
    }

    static func trimmedLines(_ text: String) -> [String] {
        var lines = text.components(separatedBy: "\n")
        while let first = lines.first, first.trimmingCharacters(in: .whitespaces).isEmpty { lines.removeFirst() }
        while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty { lines.removeLast() }
        return lines
    }

    static func trimmedTrailing(_ text: String) -> [String] {
        var lines = text.components(separatedBy: "\n")
        while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty { lines.removeLast() }
        return lines
    }

    static func firstLine(_ text: String) -> String {
        text.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty }
            .map { $0.replacing(#/\s+/#, with: " ") } ?? ""
    }

    // MARK: Paths

    /// Splits a leading `cd <dir> &&` (or `;`) off a command. Most commands an
    /// agent runs start with one; the folder belongs beside the command, not in it.
    static func splitLeadingCd(_ command: String) -> (directory: String?, command: String) {
        guard let match = command.firstMatch(of: #/^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&]+)\s*(?:&&|;)\s*/#) else {
            return (nil, command)
        }
        let directory = String(match.output.1).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
        return (directory, String(command[match.range.upperBound...]))
    }

    /// A `cd` target as the folder it named: relative ones are taken from the session's folder.
    static func resolve(_ directory: String, against base: String?) -> String {
        guard !directory.hasPrefix("/"), !directory.hasPrefix("~"), !directory.hasPrefix("$"),
              let base, !base.isEmpty else { return directory }
        return URL(fileURLWithPath: base, isDirectory: true).appendingPathComponent(directory).standardizedFileURL.path
    }

    static func homeRelative(_ path: String) -> String {
        let home = NSHomeDirectory()
        if path == home { return "~" }
        if path.hasPrefix(home + "/") { return "~" + path.dropFirst(home.count) }
        return path
    }

    static func displayPath(_ path: String, relativeTo directory: String?) -> String {
        if let directory, !directory.isEmpty, path.hasPrefix(directory + "/") {
            return String(path.dropFirst(directory.count + 1))
        }
        return homeRelative(path)
    }

    static func directory(of path: String, relativeTo base: String?) -> String? {
        let parent = (displayPath(path, relativeTo: base) as NSString).deletingLastPathComponent
        return parent.isEmpty ? nil : parent
    }

    static func fileName(_ path: String) -> String {
        (path as NSString).lastPathComponent
    }

    static func shortToolName(_ name: String) -> String {
        name.components(separatedBy: "__").last ?? name
    }

    // MARK: Structured bodies

    static func parseDiff(_ diff: String) -> [DiffLine] {
        diff.components(separatedBy: "\n").compactMap { line in
            if line.trimmingCharacters(in: .whitespaces) == "..." { return DiffLine(kind: .gap, number: "", text: "") }
            guard let sign = line.first, let match = line.dropFirst().firstMatch(of: #/^\s*(\d+) ?(.*)$/#) else { return nil }
            let kind: DiffLine.Kind = sign == "+" ? .added : sign == "-" ? .removed : .context
            return DiffLine(kind: kind, number: String(match.output.1), text: clean(String(match.output.2)))
        }
    }

    /// A line diff of each replaced block, for edits saved before Pi recorded a diff.
    static func diffFromEdits(_ args: [String: Any]) -> [DiffLine] {
        var edits = (args["edits"] as? [[String: Any]]) ?? []
        if edits.isEmpty, args["oldText"] != nil || args["newText"] != nil { edits = [args] }
        var lines: [DiffLine] = []
        for (index, edit) in edits.enumerated() {
            let old = ((edit["oldText"] as? String) ?? "").components(separatedBy: "\n")
            let new = ((edit["newText"] as? String) ?? "").components(separatedBy: "\n")
            if index > 0 { lines.append(DiffLine(kind: .gap, number: "", text: "")) }
            let difference = new.difference(from: old)
            let removed = Set(difference.removals.compactMap { if case let .remove(offset, _, _) = $0 { offset } else { nil } })
            let inserted = Set(difference.insertions.compactMap { if case let .insert(offset, _, _) = $0 { offset } else { nil } })
            for (offset, line) in old.enumerated() where removed.contains(offset) {
                lines.append(DiffLine(kind: .removed, number: "", text: clean(line)))
            }
            for (offset, line) in new.enumerated() where inserted.contains(offset) {
                lines.append(DiffLine(kind: .added, number: "", text: clean(line)))
            }
        }
        return lines
    }

    /// `file:N: text` match rows and `file-N- text` context rows. Both the text
    /// (`at 10:30: ok`) and a file name (`2026-11-26-notes.md`) can hold what looks
    /// like a separator, so a row is split where its prefix is a file the result
    /// names: the searched file itself, or the file of a match row. When every match
    /// is in one file, the file name is said once above the list instead of on every row.
    static func groupedMatches(_ lines: [String], searchPath: String? = nil) -> (matches: [Match], count: Int, file: String?) {
        struct Split { let file: String; let number: String; let text: String; let isMatch: Bool }
        func splits(_ line: String) -> [Split] {
            var result: [Split] = []
            var index = line.startIndex
            while index < line.endIndex {
                let char = line[index]
                if char == ":" || char == "-", index > line.startIndex,
                   let match = line[index...].prefixMatch(of: #/([:-])(\d+)([:-])(?: |$)/#),
                   match.output.1 == match.output.3 {
                    result.append(Split(file: String(line[..<index]), number: String(match.output.2),
                                        text: String(line[match.range.upperBound...]), isMatch: char == ":"))
                }
                index = line.index(after: index)
            }
            return result
        }
        let candidates = lines.map(splits)
        var known = Set<String>()
        if let searchPath, !searchPath.isEmpty {
            let name = (searchPath as NSString).lastPathComponent
            if candidates.contains(where: { $0.contains { $0.file == name } }) { known = [name] }
        }
        if known.isEmpty {
            // A match row's first split names its file; a context row's first split is a dash one.
            known = Set(candidates.compactMap { $0.first?.isMatch == true ? $0.first?.file : nil })
        }
        let chosen = zip(lines, candidates).map { line, splits -> (split: Split?, line: String) in
            (splits.first { known.contains($0.file) } ?? splits.first, line)
        }
        let files = Set(chosen.compactMap(\.split?.file))
        let matches = chosen.map { row -> Match in
            guard let split = row.split else { return Match(location: "", text: row.line) }
            return Match(location: files.count == 1 ? split.number : "\(split.file):\(split.number)", text: split.text)
        }
        let count = chosen.filter { $0.split.map { $0.isMatch && known.contains($0.file) } ?? false }.count
        return (matches, count, files.count == 1 ? files.first : nil)
    }

    static func checklistStatus(_ raw: String?) -> ChecklistItem.Status {
        switch raw {
        case "completed", "done": .completed
        case "in_progress", "active": .inProgress
        default: .pending
        }
    }

    static func jsonObject(_ json: String?) -> [String: Any] {
        guard let json, let data = json.data(using: .utf8) else { return [:] }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }
}
