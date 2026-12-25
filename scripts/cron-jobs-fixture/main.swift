// Lays each case out in a folder and writes down what the app's readers say about it: record <cases.json> <scratch folder> <answers.json>
import Foundation

let arguments = CommandLine.arguments
let cases = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: arguments[1]))) as! [[String: Any]]
let scratch = URL(fileURLWithPath: arguments[2])
let iso: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
}()
func time(_ date: Date) -> Int { Int((date.timeIntervalSince1970 * 1000).rounded()) }

func data(_ value: Any) -> Data {
    if let text = value as? String { return Data(text.utf8) }
    let fields = value as! [String: Any]
    if let hex = fields["hex"] as? String {
        let digits = Array(hex)
        return Data(stride(from: 0, to: digits.count, by: 2).map { UInt8(String(digits[$0...($0 + 1)]), radix: 16)! })
    }
    return Data(String(repeating: fields["repeat"] as! String, count: fields["count"] as! Int).utf8)
}

func status(_ status: PickyCronJobStatus) -> String { "\(status)" }

func describe(_ job: PickyCronJobPresentation, _ plain: (String) -> String) -> [String: Any] {
    var out: [String: Any] = ["id": job.id, "name": job.name, "displayName": job.displayName, "status": status(job.status), "enabled": job.enabled, "hasGuard": job.hasGuard, "historyTruncated": job.historyTruncated]
    out["schedule"] = job.schedule
    out["runAt"] = job.runAtText
    out["once"] = job.once
    out["timezone"] = job.timezone
    out["promptFile"] = job.promptFile.map(plain)
    out["nextRunAt"] = job.nextRunAt.map(time)
    out["lastRunAt"] = job.lastRunAt.map(time)
    out["completedAt"] = job.completedAt.map(time)
    out["createdAt"] = job.createdAt.map(time)
    out["lastExitCode"] = job.lastExitCode
    if let target = job.sessionTarget {
        var session: [String: Any] = [:]
        session["id"] = target.sessionId
        session["file"] = target.sessionFile
        out["session"] = session
    }
    if let blocker = job.blocker {
        var fields: [String: Any] = ["reason": "\(blocker.reason)", "streak": blocker.streak]
        fields["cwd"] = blocker.cwd.map(plain)
        fields["guard"] = blocker.guardCommand
        fields["lastError"] = blocker.lastError
        fields["since"] = blocker.since.map(time)
        fields["lastCheck"] = blocker.lastCheck.map(time)
        out["blocker"] = fields
    }
    out["executions"] = job.executions.map { ["at": time($0.date), "exitCode": $0.exitCode as Any? ?? NSNull()] as [String: Any] }
    return out
}

func instructions(_ value: PickyCronInstructions) -> [String: Any] {
    switch value.result {
    case .loaded(let text): return ["state": "loaded", "length": text.utf16.count, "start": String(text.prefix(40)), "isHistorical": value.isHistorical]
    case .missing: return ["state": "missing", "isHistorical": value.isHistorical]
    case .unreadable: return ["state": "unreadable", "isHistorical": value.isHistorical]
    case .unsafePath: return ["state": "unsafePath", "isHistorical": value.isHistorical]
    case .tooLarge: return ["state": "tooLarge", "isHistorical": value.isHistorical]
    }
}

var lines: [String] = []
for (index, entry) in cases.enumerated() {
    let root = scratch.appendingPathComponent("\(index)")
    let cron = root.appendingPathComponent("agent/cron")
    let fill = { (text: String) in text.replacingOccurrences(of: "{cron}", with: cron.path).replacingOccurrences(of: "{root}", with: root.path) }
    let plain = { (text: String) in text.replacingOccurrences(of: cron.path, with: "{cron}").replacingOccurrences(of: root.path, with: "{root}") }
    let files = FileManager.default
    try files.createDirectory(at: cron, withIntermediateDirectories: true)
    let url = { (path: String) in URL(fileURLWithPath: fill(path)) }
    for folder in entry["folders"] as! [String] { try files.createDirectory(at: url(folder), withIntermediateDirectories: true) }
    for (path, content) in entry["files"] as! [String: Any] {
        try files.createDirectory(at: url(path).deletingLastPathComponent(), withIntermediateDirectories: true)
        try data(content).write(to: url(path))
    }
    for (path, target) in entry["links"] as! [String: String] {
        try files.createDirectory(at: url(path).deletingLastPathComponent(), withIntermediateDirectories: true)
        try files.createSymbolicLink(atPath: fill(path), withDestinationPath: fill(target))
    }
    if let jobs = entry["jobs"] as? String { try Data(fill(jobs).utf8).write(to: cron.appendingPathComponent("jobs.json")) }

    let reader = PickyCronJobReader(preferences: .init(codingAgentDir: root.appendingPathComponent("agent").path), homeURL: root, environment: [:])
    let interval = DateInterval(start: iso.date(from: entry["start"] as! String)!, end: iso.date(from: entry["end"] as! String)!)
    let result = reader.readCalendar(interval: interval, maximumLogReads: entry["maxLogReads"] as? Int ?? 10_000)
    var answer: [String: Any] = [:]
    var jobs: [PickyCronJobPresentation] = []
    switch result {
    case .missing: answer["state"] = "missing"
    case .empty: answer["state"] = "empty"
    case .malformed: answer["state"] = "malformed"
    case .unreadable: answer["state"] = "unreadable"
    case .unsupportedVersion(let version): answer["state"] = "unsupportedVersion"; answer["version"] = version
    case .jobs(let read):
        jobs = read
        answer["state"] = "jobs"
        answer["jobs"] = read.map { describe($0, plain) }
    }
    let content = PickyCronJobContentReader(cronDirectory: cron)
    answer["instructions"] = (entry["instructions"] as! [[String: String]]).map { ask -> Any in
        guard let job = jobs.first(where: { $0.id == ask["id"] }) else { return NSNull() }
        return instructions(content.readInstructions(for: job, executionDate: ask["runAt"].flatMap(iso.date(from:))))
    }
    answer["createFolders"] = (entry["createFolders"] as! [String]).map { id -> String in
        guard let job = jobs.first(where: { $0.id == id }) else { return "noJob" }
        switch PickyCronJobRecovery.createMissingFolder(for: job) {
        case .success: return "created"
        case .failure(.notMissing): return "notMissing"
        case .failure(.failed(let reason)): return reason == "hub.calendar.blocked.folderIsFile" ? "isFile" : "failed"
        }
    }
    lines.append(String(decoding: try JSONSerialization.data(withJSONObject: answer, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self))
}
try Data("[\n\(lines.joined(separator: ",\n"))\n]\n".utf8).write(to: URL(fileURLWithPath: arguments[3]))
