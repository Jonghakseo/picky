//
//  PickyRemoteActivityLog.swift
//  Picky
//
//  Reads the gateway's audit log (`<app support>/Remote/audit.jsonl`, rotated to `.1` to `.3`) newest first, for
//  Hub > Remote access > Recent activity. The app reads the files itself, so the list works whether the gateway runs or
//  remote access is off. The line format is pinned by `contracts/remote/audit/activity.jsonl`.
//
//  Reading goes backwards in fixed chunks and stops after a bounded number of bytes per page, so a page never reads the
//  whole 20 MB; "Show more" continues from where the last page stopped, across the rotated files.
//

import Foundation

/// One line of the audit log, kept as the gateway wrote it; the sentence is made when it is shown.
nonisolated struct PickyRemoteActivityEntry: Identifiable, Equatable, Sendable {
    /// File and byte offset: unique while the files do not rotate under the list.
    let id: String
    let at: Date
    let action: String
    let fields: [String: JSONValue]

    var deviceId: String? { fields["deviceId"]?.stringValue }
    var deviceName: String? { fields["deviceName"]?.stringValue }
    var ip: String? { fields["ip"]?.stringValue }
    var ingress: PickyRemotePairingIngress? { fields["ingress"]?.stringValue.flatMap(PickyRemotePairingIngress.init(rawValue:)) }
    var channel: String? { fields["channel"]?.stringValue }

    func string(_ key: String) -> String? { fields[key]?.stringValue }
    func bool(_ key: String) -> Bool? {
        if case .bool(let value)? = fields[key] { return value }
        return nil
    }

    /// Parses one line; nil for anything that is not an audit line (a half-written last line, a stray byte).
    static func parse(_ line: Data, id: String) -> PickyRemoteActivityEntry? {
        guard let value = try? JSONDecoder().decode(JSONValue.self, from: line),
              case .object(let fields) = value,
              let action = fields["action"]?.stringValue,
              let atText = fields["at"]?.stringValue,
              let at = PickyRemoteActivityEntry.parseDate(atText) else { return nil }
        return PickyRemoteActivityEntry(id: id, at: at, action: action, fields: fields)
    }

    /// Made once: a page parses dozens of lines. `ISO8601DateFormatter` is safe to share across threads.
    private nonisolated(unsafe) static let fractionalFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    private nonisolated(unsafe) static let wholeSecondFormatter = ISO8601DateFormatter()

    private static func parseDate(_ text: String) -> Date? {
        fractionalFormatter.date(from: text) ?? wholeSecondFormatter.date(from: text)
    }
}

/// Where the next page starts: a file (0 is `audit.jsonl`, 1 to 3 the rotated ones) and the byte offset everything before
/// which is still unread.
nonisolated struct PickyRemoteActivityCursor: Equatable, Sendable {
    var file: Int
    var offset: UInt64
}

nonisolated struct PickyRemoteActivityPage: Equatable, Sendable {
    var entries: [PickyRemoteActivityEntry]
    /// Nil when every file has been read to its start.
    var next: PickyRemoteActivityCursor?
}

nonisolated struct PickyRemoteActivityReader: Sendable {
    /// `<app support>/Remote`.
    let directory: URL
    /// Read this much at a time from the end towards the start.
    var chunkBytes = 64 * 1024
    /// One page reads at most this much, even if a device filter matched little; "Show more" goes on from there.
    var maxScanBytes: UInt64 = 1024 * 1024
    /// `audit.jsonl` plus the rotated copies the gateway keeps (`AUDIT_KEPT_FILES`).
    var keptFiles = 3

    private func url(_ file: Int) -> URL {
        directory.appendingPathComponent(file == 0 ? "audit.jsonl" : "audit.jsonl.\(file)")
    }

    /// Up to `limit` entries, newest first, from `cursor` (nil: the newest line), keeping only `deviceId`'s when set.
    func page(from cursor: PickyRemoteActivityCursor?, limit: Int, deviceId: String? = nil) -> PickyRemoteActivityPage {
        var position = cursor ?? PickyRemoteActivityCursor(file: 0, offset: fileSize(0))
        var entries: [PickyRemoteActivityEntry] = []
        var scanned: UInt64 = 0
        while entries.count < limit {
            if position.offset == 0 {
                guard position.file < keptFiles else { return PickyRemoteActivityPage(entries: entries, next: nil) }
                position = PickyRemoteActivityCursor(file: position.file + 1, offset: fileSize(position.file + 1))
                continue
            }
            if scanned >= maxScanBytes { break }
            guard let (lines, start) = readLinesBackwards(file: position.file, before: position.offset) else {
                position.offset = 0
                continue
            }
            // Newest first; stop part-way when the page fills, and come back for the rest.
            var consumedTo = position.offset
            for (lineStart, data) in lines.reversed() {
                consumedTo = lineStart
                guard let entry = PickyRemoteActivityEntry.parse(data, id: "\(position.file):\(lineStart)") else { continue }
                if let deviceId, entry.deviceId != deviceId { continue }
                entries.append(entry)
                if entries.count >= limit { break }
            }
            if entries.count < limit { consumedTo = start }
            scanned += position.offset - consumedTo
            position.offset = consumedTo
        }
        let more = position.offset > 0 || (position.file < keptFiles && (position.file + 1...keptFiles).contains { fileSize($0) > 0 })
        return PickyRemoteActivityPage(entries: entries, next: more ? position : nil)
    }

    private func fileSize(_ file: Int) -> UInt64 {
        guard file <= keptFiles else { return 0 }
        let size = (try? FileManager.default.attributesOfItem(atPath: url(file).path)[.size] as? NSNumber)?.uint64Value
        return size ?? 0
    }

    /// The whole lines that end at or before `end`, read back chunk by chunk until at least one starts in range, and where
    /// the first of them starts. A line longer than one chunk is read whole.
    private func readLinesBackwards(file: Int, before end: UInt64) -> ([(UInt64, Data)], UInt64)? {
        guard let handle = try? FileHandle(forReadingFrom: url(file)) else { return nil }
        defer { try? handle.close() }
        var start = end
        var buffer = Data()
        while start > 0 {
            let step = min(UInt64(chunkBytes), start)
            start -= step
            guard (try? handle.seek(toOffset: start)) != nil, let chunk = try? handle.read(upToCount: Int(step)) else { return nil }
            buffer = chunk + buffer
            // A line starts after a newline; at the file's start the first line is whole too.
            if start == 0 || buffer.dropLast().contains(0x0A) { break }
        }
        var lines: [(UInt64, Data)] = []
        var lineStart = start
        var cursor = buffer.startIndex
        var firstWhole = start == 0
        for index in buffer.indices where buffer[index] == 0x0A {
            let lineData = buffer[cursor..<index]
            if firstWhole, !lineData.isEmpty { lines.append((lineStart, Data(lineData))) }
            firstWhole = true
            cursor = buffer.index(after: index)
            lineStart = start + UInt64(buffer.distance(from: buffer.startIndex, to: cursor))
        }
        // The text after the last newline is the end of the range (`end` is a line boundary, or the file's end).
        if cursor < buffer.endIndex, firstWhole { lines.append((lineStart, Data(buffer[cursor...]))) }
        let firstStart = lines.first?.0 ?? start
        return (lines, firstStart)
    }
}
