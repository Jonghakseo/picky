//
//  PickyMainActivityChipPolicy.swift
//  Picky
//
//  Pure display and stacking policy for main-agent cursor activity chips.
//

import Foundation

enum PickyMainActivityChipCategory: Equatable {
    case normal
    case pickle
    case thinking
}

/// The small mark in front of an activity line: the app or service it works in, or what kind of step it is.
enum PickyMainActivityIcon: Equatable {
    /// An app on this Mac, drawn with its own icon. The bundle identifier finds it when it is
    /// not running; the name finds a running app and tells two lines for one app apart.
    case app(name: String, bundleID: String?)
    /// A brand mark from the asset catalog; template marks take the text color.
    case brand(asset: String, template: Bool)
    case symbol(String)
}

struct PickyMainActivityChipModel: Equatable {
    let category: PickyMainActivityChipCategory
    let label: String
    let detail: String?
    let isRunning: Bool
    var icon: PickyMainActivityIcon? = nil
    /// When the app first saw the tool running; the line shows its elapsed time once it runs long.
    var startedAt: Date? = nil

    static func chipModel(for activity: PickyMainActivity) -> PickyMainActivityChipModel? {
        switch activity.kind {
        case .thinking:
            return PickyMainActivityChipModel(
                category: .thinking,
                label: L10n.t("overlay.activity.thinking"),
                detail: activity.thinkingPreview.map { truncate(oneLine(PickyBubbleMarkdown.displayString(for: $0)), limit: thinkingDetailLength) },
                isRunning: true
            )
        case .tool:
            guard let toolName = activity.toolName, !toolName.isEmpty else { return nil }
            let skillName = PickyToolActivityPresentation.skillName(forToolNamed: toolName, argsPreview: activity.argsPreview)
            let category: PickyMainActivityChipCategory = pickleToolNames.contains(toolName) ? .pickle : .normal
            return PickyMainActivityChipModel(
                category: category,
                label: skillName == nil ? displayName(for: toolName) : "skill",
                detail: skillName ?? detail(for: toolName, argsPreview: activity.argsPreview),
                isRunning: activity.status == "running"
            )
        }
    }

    private static let maxDetailLength = 44
    private static let thinkingDetailLength = 60
    static let pickleToolNames: Set<String> = [
        "picky_start_pickle",
        "picky_steer_pickle",
        "picky_handoff",
        "picky_side_steer",
    ]

    private static func displayName(for toolName: String) -> String {
        toolName.split(separator: "_", omittingEmptySubsequences: false).count > 1 && toolName.contains("__")
            ? toolName.components(separatedBy: "__").last ?? toolName
            : toolName
    }

    private static func detail(for toolName: String, argsPreview: String?) -> String? {
        let rawDetail: String?
        let usesFirstLineOnly: Bool
        switch toolName.lowercased() {
        case "read", "edit", "write":
            rawDetail = PickyToolHistoryRenderer.recoverStringValue(from: argsPreview, key: "path")
                .map { ($0 as NSString).lastPathComponent }
            usesFirstLineOnly = false
        case "bash":
            if let title = PickyToolHistoryRenderer.recoverStringValue(from: argsPreview, key: "title") {
                rawDetail = title
                usesFirstLineOnly = false
            } else {
                rawDetail = PickyToolHistoryRenderer.recoverStringValue(from: argsPreview, key: "command") ?? argsPreview
                usesFirstLineOnly = true
            }
        default:
            if pickleToolNames.contains(toolName) {
                rawDetail = PickyToolHistoryRenderer.recoverStringValue(from: argsPreview, key: "title")
                usesFirstLineOnly = false
            } else if let recovered = ["query", "title", "path", "url"]
                .compactMap({ PickyToolHistoryRenderer.recoverStringValue(from: argsPreview, key: $0) })
                .first {
                rawDetail = recovered
                usesFirstLineOnly = false
            } else {
                rawDetail = argsPreview
                usesFirstLineOnly = true
            }
        }

        guard let rawDetail else { return nil }
        let detail = usesFirstLineOnly
            ? rawDetail.split(whereSeparator: \.isNewline).first.map(String.init) ?? rawDetail
            : rawDetail
        let withoutUserBashPrefix = detail.hasPrefix("$ ") ? String(detail.dropFirst(2)) : detail
        let normalized = oneLine(withoutUserBashPrefix)
        guard !normalized.isEmpty, !isEmptyStructure(normalized) else { return nil }
        return truncate(normalized, limit: maxDetailLength)
    }

    /// True when the string is empty or contains only structural punctuation of
    /// an empty container (`{}`, `{ }`, `[]`, `()`), so it conveys no argument value.
    private static func isEmptyStructure(_ text: String) -> Bool {
        text.filter { !"{}[]() \t".contains($0) }.isEmpty
    }

    private static func oneLine(_ text: String) -> String {
        text
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\r", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func truncate(_ text: String, limit: Int) -> String {
        guard text.count > limit else { return text }
        return String(text.prefix(limit)) + "…"
    }
}

/// Messenger-style cursor chips for the main agent. A line names what the step
/// works on (an app, a service, files, a web page) with a small mark in front,
/// or carries a human-written description; raw tool names, paths, commands,
/// and thinking previews stay in the tool history. Steps whose target says
/// nothing to the user (git, pnpm, unknown tools) read "working".
/// Design: design/proposals/messenger-ux-2026-10.md §1-1.
enum PickyMainActivityConcisePolicy {
    static let maxLabelLength = 44

    static let chrome = PickyMainActivityIcon.app(name: "Google Chrome", bundleID: "com.google.Chrome")
    static let xcode = PickyMainActivityIcon.app(name: "Xcode", bundleID: "com.apple.dt.Xcode")

    /// What a shell command works on, read from its first program.
    enum CommandTarget: Equatable {
        case chrome
        /// `picky device`: the device control chip already names the app.
        case deviceControl
        case github
        case xcodeBuild
        case webPage
        case files
        /// A file-reading program whose output is redirected into a file (`cat > a <<EOF`).
        case editingFiles
    }

    /// `startedAt` maps a tool call id to when the app first saw it running.
    static func models(for activities: [PickyMainActivity], startedAt: [String: Date] = [:]) -> [PickyMainActivityChipModel] {
        var visible: [PickyMainActivityChipModel] = []
        var hidesRunningTool = false
        for activity in activities {
            guard var model = model(for: activity) else {
                if activity.kind == .tool, activity.status == "running" { hidesRunningTool = true }
                continue
            }
            if model.isRunning, let id = activity.toolCallId { model.startedAt = startedAt[id] }
            // Two steps in a row on the same target read as one line, the latest, unless the
            // earlier one is still running and the later one finished first (parallel calls).
            if let last = visible.last, last.label == model.label, last.icon == model.icon, last.category == model.category {
                if last.isRunning, !model.isRunning { continue }
                visible.removeLast()
            }
            visible.append(model)
        }
        // A finished line alone would read as done while a hidden tool (git, a test run) is
        // still running, so that tool gets the neutral running line.
        if !visible.isEmpty {
            if hidesRunningTool, !visible.contains(where: \.isRunning) { visible.append(workingModel) }
            return visible
        }
        // The activity stack is cleared when the main turn ends, so any tool entry
        // means the turn is still working. Keeping the chip between hidden tools
        // stops it from blinking off after each call.
        guard activities.contains(where: { $0.kind == .tool }) else { return [] }
        return [workingModel]
    }

    private static var workingModel: PickyMainActivityChipModel {
        PickyMainActivityChipModel(category: .normal, label: L10n.t("hud.liveStep.working"), detail: nil, isRunning: true)
    }

    static func model(for activity: PickyMainActivity) -> PickyMainActivityChipModel? {
        switch activity.kind {
        case .thinking:
            // Never show the reasoning text; the label alone says Picky is thinking.
            // `.normal` keeps the pulsing dot instead of a second set of dots.
            return PickyMainActivityChipModel(
                category: .normal,
                label: L10n.t("overlay.activity.thinking"),
                detail: nil,
                isRunning: true
            )
        case .tool:
            guard let toolName = activity.toolName, !toolName.isEmpty else { return nil }
            let isRunning = activity.status == "running"
            if PickyMainActivityChipModel.pickleToolNames.contains(toolName) {
                return PickyMainActivityChipModel.chipModel(for: activity)
            }
            let value = { (key: String) in
                PickyToolHistoryRenderer.recoverStringValue(from: activity.argsPreview, key: key)
                    .map { oneLine($0) }.flatMap { $0.isEmpty ? nil : truncate($0) }
            }
            let line = { (label: String, icon: PickyMainActivityIcon?, detail: String?) in
                PickyMainActivityChipModel(category: .normal, label: label, detail: detail, isRunning: isRunning, icon: icon)
            }
            let name = toolName.lowercased()
            switch name {
            case "bash", "bash_async":
                let command = PickyToolHistoryRenderer.recoverStringValue(from: activity.argsPreview, key: "command")
                    ?? activity.argsPreview.flatMap { $0.hasPrefix("$ ") ? String($0.dropFirst(2)) : nil }
                let target = command.flatMap { commandTarget(for: $0) }
                if let title = value("title") {
                    return line(title, target.flatMap { icon(for: $0) }, nil)
                }
                guard let target, let label = label(for: target) else { return nil }
                return line(label, icon(for: target), nil)
            case "read", "grep", "find", "ls":
                return line(L10n.t("overlay.activity.readingFiles"), .symbol("doc.text"), nil)
            case "edit", "multiedit", "write":
                return line(L10n.t("overlay.activity.editingFiles"), .symbol("pencil"), nil)
            case "fetch_content":
                return line(L10n.t("overlay.activity.webPage"), .symbol("globe"), nil)
            case "vault_browser_fill":
                return line(L10n.t("deviceControl.activity.operating", "Google Chrome"), chrome, nil)
            case "recall", "memory_recall", "vcc_recall", "session_recall":
                return line(L10n.t("overlay.activity.memory.recall"), .symbol("brain"), value("query"))
            case "remember", "memory_remember":
                return line(L10n.t("overlay.activity.memory.remember"), .symbol("brain"), value("title"))
            case "forget", "memory_forget":
                return line(L10n.t("overlay.activity.memory.forget"), .symbol("brain"), nil)
            case "web_search":
                let query = value("query") ?? firstQuery(activity.argsPreview)
                return line(L10n.t("overlay.activity.webSearch"), .symbol("magnifyingglass"), query)
            default:
                if let google = googleWorkspaceLine(toolName: name) {
                    return line(L10n.t(google.labelKey), .brand(asset: google.asset, template: false), nil)
                }
                guard let server = mcpServerName(toolName: toolName, argsPreview: activity.argsPreview) else { return nil }
                return line(L10n.t("overlay.activity.mcp", server), mcpServerIcon(server), nil)
            }
        }
    }

    private static func googleWorkspaceLine(toolName: String) -> (labelKey: String, asset: String)? {
        let services: [(prefix: String, labelKey: String, asset: String)] = [
            ("google_calendar_", "overlay.activity.calendar", "google-logo"),
            ("google_gmail_", "overlay.activity.mail", "gmail-logo"),
            ("google_docs_", "overlay.activity.documents", "google-docs-logo"),
            ("google_sheets_", "overlay.activity.documents", "google-sheets-logo"),
            ("google_drive_", "overlay.activity.documents", "google-drive-logo"),
        ]
        return services.first { toolName.hasPrefix($0.prefix) }.map { ($0.labelKey, $0.asset) }
    }

    /// Servers whose brand mark ships in the asset catalog; others keep the plain dot.
    private static func mcpServerIcon(_ server: String) -> PickyMainActivityIcon? {
        let lowered = server.lowercased()
        let marks: [(match: String, asset: String, template: Bool)] = [
            ("github", "github-logo", true), ("sentry", "sentry-logo", true), ("notion", "notion-logo", false),
            ("slack", "slack-logo", false), ("linear", "linear-logo", false), ("jira", "jira-logo", false),
            ("atlassian", "jira-logo", false), ("figma", "figma-logo", false),
        ]
        return marks.first { lowered.contains($0.match) }.map { .brand(asset: $0.asset, template: $0.template) }
    }

    private static func label(for target: CommandTarget) -> String? {
        switch target {
        case .chrome: L10n.t("deviceControl.activity.operating", "Google Chrome")
        case .deviceControl: nil
        case .github: L10n.t("overlay.activity.github")
        case .xcodeBuild: L10n.t("overlay.activity.xcodeBuild")
        case .webPage: L10n.t("overlay.activity.webPage")
        case .files: L10n.t("overlay.activity.readingFiles")
        case .editingFiles: L10n.t("overlay.activity.editingFiles")
        }
    }

    private static func icon(for target: CommandTarget) -> PickyMainActivityIcon? {
        switch target {
        case .chrome: chrome
        case .deviceControl: nil
        case .github: .brand(asset: "github-logo", template: true)
        case .xcodeBuild: xcode
        case .webPage: .symbol("globe")
        case .files: .symbol("doc.text")
        case .editingFiles: .symbol("pencil")
        }
    }

    /// The target of the first program a command runs, past `cd`, `export`, environment
    /// assignments, and wrappers such as `sudo`. Nil when that program names nothing the
    /// user would recognize (git, pnpm, python, a script).
    static func commandTarget(for command: String) -> CommandTarget? {
        let firstLine = command.split(whereSeparator: \.isNewline).first.map(String.init) ?? command
        let separators = ["&&", "||", ";", "|"]
        var segments = [firstLine]
        for separator in separators {
            segments = segments.flatMap { $0.components(separatedBy: separator) }
        }
        let wrappers: Set<String> = ["sudo", "env", "time", "command", "exec", "nohup"]
        let setup: Set<String> = ["cd", "pushd", "export", "set", "source", ".", "unset"]
        for segment in segments {
            var words = segment.split(whereSeparator: \.isWhitespace).map(String.init)[...]
            while let first = words.first, wrappers.contains(first) || isAssignment(first) {
                words = words.dropFirst()
            }
            guard let first = words.first else { continue }
            let program = (first as NSString).lastPathComponent
            if setup.contains(program) { continue }
            let next = words.dropFirst().first
            switch program {
            case "picky":
                if next == "chrome" { return .chrome }
                return next == "device" ? .deviceControl : nil
            case "gh": return .github
            case "xcodebuild": return .xcodeBuild
            case "curl", "wget": return .webPage
            case "rg", "grep", "find", "fd", "ls", "cat", "head", "tail", "wc", "tree":
                return redirectsIntoFile(words) ? .editingFiles : .files
            default: return nil
            }
        }
        return nil
    }

    /// True when standard output goes into a file (`> a`, `>>a`). Redirects of another stream
    /// (`2>`, `&>`), duplications (`>&2`), and `/dev/null` do not count.
    private static func redirectsIntoFile(_ words: ArraySlice<String>) -> Bool {
        var words = words
        while let word = words.popFirst() {
            guard word.hasPrefix(">") else { continue }
            var target = word.drop { $0 == ">" }
            if target.isEmpty, let next = words.first { target = Substring(next) }
            if !target.isEmpty, !target.hasPrefix("&"), target != "/dev/null" { return true }
        }
        return false
    }

    private static func isAssignment(_ word: String) -> Bool {
        guard let equals = word.firstIndex(of: "="), equals != word.startIndex else { return false }
        return word[..<equals].allSatisfy { $0.isLetter || $0.isNumber || $0 == "_" }
    }

    /// MCP tools arrive either directly as `mcp__<server>__<tool>` or, with Pi's
    /// default codemode exposure, inside a `codemode` script as
    /// `tools.mcp__<server>__<tool>(...)`. Both collapse to the server name.
    static func mcpServerName(toolName: String, argsPreview: String?) -> String? {
        let source: String
        if toolName.hasPrefix("mcp__") {
            source = toolName
        } else if toolName.lowercased() == "codemode", let argsPreview {
            source = argsPreview
        } else {
            return nil
        }
        guard let start = source.range(of: "mcp__") else { return nil }
        let rest = source[start.upperBound...]
        guard let end = rest.range(of: "__") else { return nil }
        let server = String(rest[..<end.lowerBound])
        return server.isEmpty || server.contains(where: { !($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") })
            ? nil : server
    }

    private static func firstQuery(_ argsPreview: String?) -> String? {
        guard let data = argsPreview?.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let first = (object["queries"] as? [String])?.first else { return nil }
        return truncate(oneLine(first))
    }

    private static func oneLine(_ text: String) -> String {
        text.split(whereSeparator: \.isNewline).joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func truncate(_ text: String) -> String {
        text.count > maxLabelLength ? String(text.prefix(maxLabelLength)) + "…" : text
    }
}

struct PickyMainActivityStack {
    static func apply(_ new: PickyMainActivity, to current: [PickyMainActivity]) -> [PickyMainActivity] {
        guard new.kind == .tool else { return [new] }

        if let toolCallId = new.toolCallId,
           let index = current.firstIndex(where: { $0.toolCallId == toolCallId }) {
            var updated = current
            updated[index] = activity(current[index], updatingStatusTo: new.status)
            return updated
        }

        guard new.status == "running" else { return current }
        let previous = current.last.flatMap { $0.kind == .tool ? $0 : nil }
        return (previous.map { [$0] } ?? []) + [new]
    }

    private static func activity(_ existing: PickyMainActivity, updatingStatusTo status: String?) -> PickyMainActivity {
        PickyMainActivity(
            kind: existing.kind,
            toolCallId: existing.toolCallId,
            toolName: existing.toolName,
            status: status,
            argsPreview: existing.argsPreview,
            thinkingPreview: existing.thinkingPreview
        )
    }
}
