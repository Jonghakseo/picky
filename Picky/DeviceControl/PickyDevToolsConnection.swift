//
//  PickyDevToolsConnection.swift
//  Picky
//
//  A minimal Chrome DevTools Protocol client for the one thing Cua has no tool for: the DevTools endpoint of a
//  browser Picky itself launched (design 8.5.3 and 8.5.5). It sends a command and waits for its answer, and keeps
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

// MARK: - File pickers

enum PickyBrowserFileChooserOutcome: Equatable {
    /// The picker opened for the click and took the files; the click's own answer, for grading.
    case uploaded(click: PickyCuaToolResult)
    /// The click went through but opened no file picker.
    case noPicker
    case clickRefused(PickyCuaToolResult)
    /// Not a Picky window: Picky holds no DevTools endpoint of the user's own browser.
    case unsupported
    case failed(String)
}

/// Clicks an element with the page's file picker intercepted, and gives the files to the input the picker was for.
@MainActor
protocol PickyBrowserFileChooserUploading: AnyObject {
    func upload(_ files: [String], intoBrowserPID pid: Int, pageURL: String?, click: @escaping () async throws -> PickyCuaToolResult) async -> PickyBrowserFileChooserOutcome
}

/// `Page.setInterceptFileChooserDialog`, the click, `Page.fileChooserOpened`, then `DOM.setFileInputFiles` on the
/// input it names. Measured 2026-10-30 on a hidden `<input type=file>` behind a button: no panel opened, the click
/// answered in 0.13 s, and the page received the file.
@MainActor
final class PickyBrowserFileChooserUploader: PickyBrowserFileChooserUploading {
    var pickerWait: TimeInterval = 5

    func upload(_ files: [String], intoBrowserPID pid: Int, pageURL: String?, click: @escaping () async throws -> PickyCuaToolResult) async -> PickyBrowserFileChooserOutcome {
        guard let endpoint = PickyChromeCookieImporter.devToolsEndpoint(ofPID: pid) else { return .failed("The Picky browser window has no DevTools endpoint.") }
        let connection = PickyDevToolsConnection(endpoint: endpoint)
        defer { connection.close() }
        do {
            let targets = (try await connection.send("Target.getTargets")["targetInfos"] as? [[String: Any]] ?? []).filter { $0["type"] as? String == "page" }
            guard let page = targets.first(where: { $0["url"] as? String == pageURL }) ?? (targets.count == 1 ? targets.first : nil),
                  let targetID = page["targetId"] as? String else { return .failed("The page could not be found in the Picky browser window.") }
            guard let session = try await connection.send("Target.attachToTarget", ["targetId": targetID, "flatten": true])["sessionId"] as? String else {
                return .failed("The page could not be reached through DevTools.")
            }
            try await connection.send("Page.enable", sessionId: session)
            try await connection.send("Page.setInterceptFileChooserDialog", ["enabled": true], sessionId: session)
            let outcome: PickyBrowserFileChooserOutcome
            let clicked = try await click()
            if clicked.isError {
                outcome = .clickRefused(clicked)
            } else if let opened = try await connection.waitForEvent("Page.fileChooserOpened", sessionId: session, timeout: pickerWait),
                      let node = opened["backendNodeId"] as? Int {
                if opened["mode"] as? String == "selectSingle", files.count > 1 {
                    outcome = .failed("This file input takes one file at a time.")
                } else {
                    try await connection.send("DOM.setFileInputFiles", ["files": files, "backendNodeId": node], sessionId: session)
                    outcome = .uploaded(click: clicked)
                }
            } else {
                outcome = .noPicker
            }
            try? await connection.send("Page.setInterceptFileChooserDialog", ["enabled": false], sessionId: session)
            try? await connection.send("Target.detachFromTarget", ["sessionId": session])
            return outcome
        } catch let failure as PickyDevToolsConnection.Failure {
            return .failed(failure.message)
        } catch {
            return .failed("DevTools refused the upload (\(error.localizedDescription))")
        }
    }
}
