//
//  PickyDevToolsConnection.swift
//  Picky
//
//  A minimal Chrome DevTools Protocol client for the one thing Cua has no tool for: the DevTools endpoint of a
//  browser Picky itself launched (design 8.5.3). It sends a command and waits for its answer, and keeps
//  the events that arrive meanwhile for `waitForEvent`. Never used on the user's own browser.
//

import Foundation

@MainActor
final class PickyDevToolsConnection {
    struct Failure: Error, Equatable { var message: String }

    private let task: URLSessionWebSocketTask
    private var nextID = 0
    /// Every message received and not yet taken, oldest first, as raw JSON. One reader fills it for the connection's
    /// life: a `receive()` cannot be called off once started (cancelling its Swift task does not end it, measured
    /// 2026-10-30), so waits never race one against a timer; they look here instead.
    private var inbox: [Data] = []
    /// Why the reader stopped, once it has.
    private var closedReason: String?
    private var reader: Task<Void, Never>?

    init(endpoint: URL) {
        task = URLSession.shared.webSocketTask(with: endpoint)
        task.resume()
    }

    /// Starts the reader once the first send went out: a `receive()` before the handshake ends fails at once with
    /// "socket is not connected" (measured 2026-10-30), while a send waits for the connection.
    private func startReading() {
        guard reader == nil else { return }
        let task = self.task
        reader = Task { [weak self] in
            while true {
                switch await Self.receiveOne(task) {
                case .success(let data): self?.inbox.append(data)
                case .failure(let error):
                    self?.closedReason = error.localizedDescription
                    return
                }
            }
        }
    }

    func close() {
        task.cancel(with: .normalClosure, reason: nil)
        reader?.cancel()
    }

    nonisolated private static func receiveOne(_ task: URLSessionWebSocketTask) async -> Result<Data, Error> {
        do {
            switch try await task.receive() {
            case .data(let value): return .success(value)
            case .string(let value): return .success(Data(value.utf8))
            @unknown default: return .success(Data())
            }
        } catch {
            return .failure(error)
        }
    }

    /// Sends one command (to a page session when `sessionId` is given) and returns its `result`.
    @discardableResult
    func send(_ method: String, _ params: [String: Any] = [:], sessionId: String? = nil, timeout: TimeInterval = 5) async throws -> [String: Any] {
        nextID += 1
        let id = nextID
        var message: [String: Any] = ["id": id, "method": method, "params": params]
        if let sessionId { message["sessionId"] = sessionId }
        // A text frame: Chrome's DevTools endpoint closes the connection on a binary one (measured 2026-10-30).
        try await task.send(.string(String(decoding: try JSONSerialization.data(withJSONObject: message), as: UTF8.self)))
        startReading()
        guard let object = try await take(timeout: timeout, where: { $0["id"] as? Int == id }) else {
            throw Failure(message: "DevTools did not answer \(method) in time.")
        }
        if let error = object["error"] as? [String: Any] { throw Failure(message: error["message"] as? String ?? "\(method) failed") }
        return object["result"] as? [String: Any] ?? [:]
    }

    /// The `params` of the first event named `method` (for `sessionId` when given), or nil after `timeout`.
    func waitForEvent(_ method: String, sessionId: String? = nil, timeout: TimeInterval) async throws -> [String: Any]? {
        try await take(timeout: timeout) { object in
            object["method"] as? String == method && (sessionId == nil || object["sessionId"] as? String == sessionId)
        }.map { $0["params"] as? [String: Any] ?? [:] }
    }

    private func take(timeout: TimeInterval, where matches: ([String: Any]) -> Bool) async throws -> [String: Any]? {
        let limit = Date().addingTimeInterval(timeout)
        while true {
            for (index, data) in inbox.enumerated() {
                guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any], matches(object) else { continue }
                inbox.remove(at: index)
                return object
            }
            if let closedReason { throw Failure(message: "DevTools closed the connection: \(closedReason)") }
            if Date() >= limit { return nil }
            try await Task.sleep(for: .milliseconds(20))
        }
    }
}
