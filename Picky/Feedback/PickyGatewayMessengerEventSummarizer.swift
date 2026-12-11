//
//  PickyGatewayMessengerEventSummarizer.swift
//  Picky
//
//  The remote gateway's messenger lines for the diagnostics bundle. A Telegram
//  connection that kept retrying showed only "reconnecting (network)" in the Hub,
//  and the gateway log that said why was not in the bundle (0.23.18 feedback).
//  Only the gateway's own structured `picky-gateway startup` and `telegram ...` lines
//  are kept, which hold scalars (method, error code, addresses tried) and Telegram's
//  answer to getMe or getUpdates, never message text. `messenger ... failed` lines are
//  left out: their error text can quote Telegram's answer to a sent reply. The raw
//  gateway log is not attached. Values that look like tokens
//  and the user's home folder are redacted as in every other diagnostics file.
//

import Foundation

enum PickyGatewayMessengerEventSummarizer {
    static let defaultMaxSourceBytes = 2_000_000
    static let defaultMaxLines = 200

    static func summarize(
        from stdoutURL: URL,
        maxSourceBytes: Int = defaultMaxSourceBytes,
        maxLines: Int = defaultMaxLines,
        fileManager: FileManager = .default
    ) -> String {
        guard fileManager.fileExists(atPath: stdoutURL.path) else {
            return header + "\n(no gateway stdout log present: remote access may never have run on this Mac)"
        }
        guard let text = readTailText(from: stdoutURL, maxBytes: maxSourceBytes) else {
            return header + "\n(gateway stdout log could not be read)"
        }
        let kept = messengerLines(in: text).suffix(max(1, maxLines))
        guard !kept.isEmpty else {
            return header + "\n(no telegram lines in the recent gateway log)"
        }
        return ([header, ""] + kept.map(PickyDiagnosticTextRedactor.redact)).joined(separator: "\n")
    }

    /// The structured lines worth keeping: gateway starts and the Telegram connection's events.
    static func messengerLines(in text: String) -> [String] {
        text.split(whereSeparator: { $0.isNewline }).compactMap { raw in
            let line = String(raw)
            guard let marker = line.range(of: " picky-gateway ") else { return nil }
            let event = line[marker.upperBound...]
            return keptEventPrefixes.contains(where: { event.hasPrefix($0) }) ? line : nil
        }
    }

    private static let keptEventPrefixes = ["startup ", "telegram "]

    private static var header: String {
        "# Remote gateway messenger events\n# Raw gateway stdout is NOT attached. Only startup and telegram lines are kept."
    }

    private static func readTailText(from url: URL, maxBytes: Int) -> String? {
        do {
            let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
            let fileSize = attributes[.size] as? UInt64 ?? 0
            let bytesToRead = min(fileSize, UInt64(max(1, maxBytes)))
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            if fileSize > bytesToRead {
                try handle.seek(toOffset: fileSize - bytesToRead)
            }
            let data = try handle.readToEnd() ?? Data()
            return String(decoding: data, as: UTF8.self)
        } catch {
            return nil
        }
    }
}
