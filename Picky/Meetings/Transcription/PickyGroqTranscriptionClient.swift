//
//  PickyGroqTranscriptionClient.swift
//  Picky
//
//  One upload to Groq's Whisper endpoint (`/openai/v1/audio/transcriptions`, `verbose_json`), paced and retried so
//  a meeting never takes the request rate dictation shares (plan 3.2): at most five requests a minute, and a 429
//  waits for `retry-after` or 10 s, whichever is longer, doubling up to two minutes.
//

import Foundation

nonisolated enum PickyGroqVerboseJSON {
    /// A segment is a possible hallucination when Whisper itself doubts it: `no_speech_prob` above this, `avg_logprob` below
    /// the second, or `compression_ratio` above the third. The last two are Whisper's own fallback thresholds (looping text
    /// compresses well, and a low average log probability means the model was guessing).
    static let suspectNoSpeechProbability = 0.6
    static let suspectAverageLogProbability = -1.0
    static let suspectCompressionRatio = 2.4

    private struct Response: Decodable {
        struct Segment: Decodable {
            let start: Double
            let end: Double
            let text: String
            let noSpeechProb: Double?
            let avgLogprob: Double?
            let compressionRatio: Double?

            enum CodingKeys: String, CodingKey {
                case start, end, text
                case noSpeechProb = "no_speech_prob"
                case avgLogprob = "avg_logprob"
                case compressionRatio = "compression_ratio"
            }

            var isSuspect: Bool {
                (noSpeechProb ?? 0) > PickyGroqVerboseJSON.suspectNoSpeechProbability
                    || (avgLogprob ?? 0) < PickyGroqVerboseJSON.suspectAverageLogProbability
                    || (compressionRatio ?? 0) > PickyGroqVerboseJSON.suspectCompressionRatio
            }
        }

        let text: String?
        let segments: [Segment]?
    }

    /// Segments with their times moved by `offset` seconds (where the uploaded piece starts in the recording).
    /// A response with text but no segments becomes one segment over `fallbackDuration`.
    static func parse(_ data: Data, offset: TimeInterval, fallbackDuration: TimeInterval = 0) throws -> [PickyMeetingTranscribedSegment] {
        let response: Response
        do {
            response = try JSONDecoder().decode(Response.self, from: data)
        } catch {
            throw PickyMeetingTranscriptionError.failed("Groq sent an answer Picky cannot read: \(error.localizedDescription)")
        }
        func milliseconds(_ seconds: Double) -> Int { max(0, Int(((offset + seconds) * 1_000).rounded())) }
        var segments: [PickyMeetingTranscribedSegment] = []
        for segment in response.segments ?? [] {
            let text = segment.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            segments.append(PickyMeetingTranscribedSegment(
                startMs: milliseconds(segment.start),
                endMs: max(milliseconds(segment.start), milliseconds(segment.end)),
                text: text,
                suspect: segment.isSuspect
            ))
        }
        if segments.isEmpty, let text = response.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
            segments.append(PickyMeetingTranscribedSegment(startMs: milliseconds(0), endMs: milliseconds(fallbackDuration), text: text))
        }
        return segments
    }
}

nonisolated final class PickyGroqTranscriptionClient: @unchecked Sendable {
    typealias Send = @Sendable (URLRequest) async throws -> (Data, URLResponse)

    struct Request: Sendable {
        var apiKey: String
        var baseURL: URL
        var model: String
        var language: String?
        var prompt: String?
        var audio: Data
        var fileName: String
        var contentType: String
    }

    /// Five requests a minute leaves the rest of the 20 to dictation.
    static let minimumRequestInterval: TimeInterval = 12
    static let firstBackoff: TimeInterval = 10
    static let longestBackoff: TimeInterval = 120
    static let maximumAttempts = 8

    private let send: Send
    private let sleep: @Sendable (TimeInterval) async throws -> Void
    private let now: @Sendable () -> Date
    private let lock = NSLock()
    private var lastRequestAt: Date?

    init(
        send: @escaping Send = { try await URLSession.shared.data(for: $0) },
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) },
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.send = send
        self.sleep = sleep
        self.now = now
    }

    /// Sends one piece. `offset` is where the piece starts in the recording.
    func transcribe(_ request: Request, offset: TimeInterval, duration: TimeInterval) async throws -> [PickyMeetingTranscribedSegment] {
        let urlRequest = Self.urlRequest(for: request)
        var backoff = Self.firstBackoff
        for _ in 0..<Self.maximumAttempts {
            try Task.checkCancellation()
            try await pace()
            let (data, response) = try await sendRequest(urlRequest)
            switch response.statusCode {
            case 200..<300:
                return try PickyGroqVerboseJSON.parse(data, offset: offset, fallbackDuration: duration)
            case 429:
                let advised = response.value(forHTTPHeaderField: "retry-after").flatMap(Double.init) ?? 0
                // An hourly or daily audio limit answers with a long wait; sleeping through it here would hold the
                // meeting in "transcribing" with no end in sight, so it goes back to the Host as a retry time.
                if advised > Self.longestBackoff {
                    throw PickyMeetingTranscriptionError.groqBudget(resumeAt: now().addingTimeInterval(advised))
                }
                try await sleep(max(advised, backoff))
                backoff = min(backoff * 2, Self.longestBackoff)
            case 401, 403:
                throw PickyMeetingTranscriptionError.failed("Groq did not accept the API key (HTTP \(response.statusCode)).")
            default:
                let body = String(data: data, encoding: .utf8)?.prefix(200) ?? ""
                throw PickyMeetingTranscriptionError.failed("Groq answered HTTP \(response.statusCode): \(body)")
            }
        }
        throw PickyMeetingTranscriptionError.failed("Groq kept answering \"too many requests\".")
    }

    // MARK: Private

    private func sendRequest(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await send(request)
        guard let http = response as? HTTPURLResponse else {
            throw PickyMeetingTranscriptionError.failed("Groq sent no HTTP answer.")
        }
        return (data, http)
    }

    private func pace() async throws {
        let wait = reservePause()
        if wait > 0 { try await sleep(wait) }
    }

    /// How long the next request must wait to stay under the rate; books the slot it will take.
    private func reservePause() -> TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        let wait = lastRequestAt.map { Self.minimumRequestInterval - now().timeIntervalSince($0) } ?? 0
        lastRequestAt = now().addingTimeInterval(max(0, wait))
        return wait
    }

    static func urlRequest(for request: Request) -> URLRequest {
        let boundary = "PickyMeeting-\(UUID().uuidString)"
        var body = Data()
        func field(_ name: String, _ value: String) {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8))
        }
        field("model", request.model)
        field("response_format", "verbose_json")
        field("temperature", "0")
        if let language = request.language { field("language", language) }
        if let prompt = request.prompt { field("prompt", prompt) }
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(request.fileName)\"\r\nContent-Type: \(request.contentType)\r\n\r\n".utf8))
        body.append(request.audio)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))

        var urlRequest = URLRequest(url: request.baseURL.appendingPathComponent("v1").appendingPathComponent("audio").appendingPathComponent("transcriptions"))
        urlRequest.httpMethod = "POST"
        urlRequest.timeoutInterval = 600
        urlRequest.setValue("Bearer \(request.apiKey)", forHTTPHeaderField: "Authorization")
        urlRequest.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        urlRequest.httpBody = body
        return urlRequest
    }
}
