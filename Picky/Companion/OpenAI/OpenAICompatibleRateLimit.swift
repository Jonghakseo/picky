//
//  OpenAICompatibleRateLimit.swift
//  Picky
//
//  Who answers an OpenAI-compatible audio request (OpenAI, Groq, or a server the
//  user set), and what an HTTP 429 from it says: which limit was hit and when
//  the next request may go out.
//

import Foundation

/// The service behind an OpenAI-compatible endpoint. Groq reuses the OpenAI
/// provider with its own base URL, so logs and errors must name the real one.
struct OpenAICompatibleProviderIdentity: Equatable, Sendable {
    /// Lowercase name for latency logs (`provider=`).
    let logName: String
    /// Name shown to the user in error messages.
    let displayName: String

    static let openAI = OpenAICompatibleProviderIdentity(logName: "openai", displayName: "OpenAI")
    static let groq = OpenAICompatibleProviderIdentity(logName: "groq", displayName: "Groq")

    /// OpenAI for the default base URL; otherwise the server the user pointed at, named by its host.
    static func forOpenAIBaseURL(_ baseURL: URL) -> OpenAICompatibleProviderIdentity {
        // Compare hosts: a Settings URL like `https://api.openai.com/` keeps its trailing slash.
        guard baseURL.host?.lowercased() != OpenAIAudioConfiguration.defaultBaseURL.host else { return .openAI }
        if baseURL.host?.lowercased() == GroqTranscriptionDefaults.baseURL.host { return .groq }
        return OpenAICompatibleProviderIdentity(
            logName: "openai-compatible",
            displayName: baseURL.host ?? "OpenAI-compatible server"
        )
    }
}

/// Which limit a 429 reports. Groq names it in the error message
/// ("… on requests per day (RPD): Limit 100, Used 100 …").
enum OpenAICompatibleRateLimitKind: String, Equatable, Sendable {
    case requestsPerMinute = "rpm"
    case requestsPerDay = "rpd"
    case audioSecondsPerHour = "ash"
    case audioSecondsPerDay = "asd"
    /// OpenAI `insufficient_quota`: the account has no credit left.
    case quota = "quota"
    case unknown = "unknown"
}

struct OpenAICompatibleRateLimit: Equatable, Sendable {
    /// Longest wait kept from a response. A custom server can send `inf` or a huge number,
    /// and converting that to `Int` for the message or the log would trap.
    static let longestRetryAfter: TimeInterval = 7 * 24 * 3_600

    /// Seconds until the provider accepts the next request, when it said so.
    var retryAfter: TimeInterval?
    var kind: OpenAICompatibleRateLimitKind
    /// `x-ratelimit-*` headers without the prefix, sorted and redacted, for logs only.
    var headerSummary: String?

    init(retryAfter: TimeInterval?, kind: OpenAICompatibleRateLimitKind, headerSummary: String? = nil) {
        self.retryAfter = retryAfter
        self.kind = kind
        self.headerSummary = headerSummary
    }

    static func parse(
        response: HTTPURLResponse,
        body: String,
        provider: OpenAICompatibleProviderIdentity,
        now: Date = Date()
    ) -> OpenAICompatibleRateLimit {
        let headers = rateLimitHeaders(of: response)
        let kind = kind(fromBody: body) ?? kind(fromHeaders: headers, provider: provider)
        var retryAfter = response.value(forHTTPHeaderField: "retry-after").flatMap { retryAfterSeconds($0, now: now) }
            ?? retryAfterFromBody(body)
        if retryAfter == nil, kind == .requestsPerDay, provider == .groq,
           let reset = headers["reset-requests"].flatMap({ durationSeconds($0) }) {
            retryAfter = reset
        }
        let summary = headers.isEmpty
            ? nil
            : PickyDiagnosticTextRedactor.redact(
                headers.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ",")
            )
        return OpenAICompatibleRateLimit(retryAfter: bounded(retryAfter), kind: kind, headerSummary: summary)
    }

    /// Finite and at most `longestRetryAfter`; anything else is treated as unknown.
    static func bounded(_ seconds: TimeInterval?) -> TimeInterval? {
        guard let seconds, seconds.isFinite, seconds >= 0 else { return nil }
        return min(seconds, longestRetryAfter)
    }

    /// `latencyLog` fields: `limit=rpd retryAfter=42s rateLimit=limit-requests=100,…`.
    var logFields: String {
        var fields = ["limit=\(kind.rawValue)"]
        if let retryAfter = Self.bounded(retryAfter) { fields.append("retryAfter=\(Int(retryAfter.rounded(.up)))s") }
        if let headerSummary { fields.append("rateLimit=\(headerSummary)") }
        return fields.joined(separator: " ")
    }

    // MARK: Parsing

    private static func rateLimitHeaders(of response: HTTPURLResponse) -> [String: String] {
        var headers: [String: String] = [:]
        for (key, value) in response.allHeaderFields {
            guard let name = (key as? String)?.lowercased(), name.hasPrefix("x-ratelimit-") else { continue }
            let trimmedValue = "\(value)".trimmingCharacters(in: .whitespacesAndNewlines)
            headers[String(name.dropFirst("x-ratelimit-".count))] = trimmedValue
        }
        return headers
    }

    private static func kind(fromBody body: String) -> OpenAICompatibleRateLimitKind? {
        let text = body.lowercased()
        if text.contains("(rpm)") || text.contains("requests per minute") || text.contains("requests per min ") {
            return .requestsPerMinute
        }
        if text.contains("(rpd)") || text.contains("requests per day") { return .requestsPerDay }
        let mentionsAudio = text.contains("audio") || text.contains("seconds")
        if text.contains("(ash)") || text.contains("(asph)") || (mentionsAudio && text.contains("per hour")) {
            return .audioSecondsPerHour
        }
        if text.contains("(asd)") || text.contains("(aspd)") || (mentionsAudio && text.contains("per day")) {
            return .audioSecondsPerDay
        }
        if text.contains("insufficient_quota") { return .quota }
        return nil
    }

    /// Groq's `x-ratelimit-*-requests` headers count requests per day; OpenAI's count requests per minute.
    private static func kind(
        fromHeaders headers: [String: String],
        provider: OpenAICompatibleProviderIdentity
    ) -> OpenAICompatibleRateLimitKind {
        guard headers["remaining-requests"] == "0" else { return .unknown }
        switch provider.logName {
        case OpenAICompatibleProviderIdentity.groq.logName: return .requestsPerDay
        case OpenAICompatibleProviderIdentity.openAI.logName: return .requestsPerMinute
        default: return .unknown
        }
    }

    /// `retry-after` is seconds (`2`, `2.5`) or an HTTP date.
    static func retryAfterSeconds(_ value: String, now: Date) -> TimeInterval? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if let seconds = Double(trimmed) { return seconds >= 0 ? seconds : nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "GMT")
        formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        guard let date = formatter.date(from: trimmed) else { return nil }
        return max(0, date.timeIntervalSince(now))
    }

    /// Groq and OpenAI write "Please try again in 6m31.2s" in the message.
    private static func retryAfterFromBody(_ body: String) -> TimeInterval? {
        guard let range = body.range(of: #"(?i)try again in\s+([0-9hms.]+)"#, options: .regularExpression) else { return nil }
        let match = body[range]
        guard let duration = match.split(whereSeparator: \.isWhitespace).last else { return nil }
        return durationSeconds(String(duration).trimmingCharacters(in: CharacterSet(charactersIn: ".")))
    }

    /// Go-style durations used in Groq headers and messages: `7.66s`, `2m59.56s`, `1h2m`, `120ms`.
    static func durationSeconds(_ value: String) -> TimeInterval? {
        let pattern = #"([0-9]+(?:\.[0-9]+)?)(ms|h|m|s)"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let fullRange = NSRange(text.startIndex..<text.endIndex, in: text)
        let matches = regex.matches(in: text, range: fullRange)
        guard !matches.isEmpty, matches.reduce(0, { $0 + $1.range.length }) == fullRange.length else { return nil }
        var total: TimeInterval = 0
        for match in matches {
            guard let numberRange = Range(match.range(at: 1), in: text),
                  let unitRange = Range(match.range(at: 2), in: text),
                  let number = Double(text[numberRange]) else { return nil }
            switch text[unitRange] {
            case "h": total += number * 3_600
            case "m": total += number * 60
            case "ms": total += number / 1_000
            default: total += number
            }
        }
        return total
    }
}
