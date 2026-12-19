//
//  PickyCuaDriverClient.swift
//  Picky
//
//  One Unix socket connection per call to the embedded Cua Driver daemon (docs/device-control-design.md
//  8.5): write one JSON line, read one JSON line. The protocol is Cua's own
//  `{"method":"call","name":<tool>,"args":<json>}` and `{"ok":bool,"result"?,"error"?,"exit_code"?}`.
//

import Darwin
import Foundation

/// A decoded answer from one tool. `isError` is the tool's own refusal, not a transport failure.
struct PickyCuaToolResult: Equatable {
    var isError: Bool
    var text: String
    var structured: [String: JSONValue]

    /// The refusal or error code Cua put in `structuredContent` (`refusal.code`, then `code`).
    var code: String? {
        for key in ["refusal", "error"] {
            if case .object(let object)? = structured[key], case .string(let code)? = object["code"] { return code }
        }
        if case .string(let code)? = structured["code"] { return code }
        return nil
    }

    var message: String {
        if case .object(let refusal)? = structured["refusal"], case .string(let message)? = refusal["message"] { return message }
        if case .object(let error)? = structured["error"], case .string(let hint)? = error["hint"] ?? error["message"] { return hint }
        if case .string(let hint)? = structured["hint"], isError { return hint }
        return text
    }

    var effect: String? {
        if case .string(let effect)? = structured["effect"] { return effect }
        return nil
    }

    func string(_ key: String) -> String? {
        if case .string(let value)? = structured[key] { return value }
        return nil
    }

    func bool(_ key: String) -> Bool? {
        if case .bool(let value)? = structured[key] { return value }
        return nil
    }
}

/// Arguments every call of one kind carries.
enum PickyCuaInputArguments {
    /// The engine holds an input's answer while it watches for a window the input opened (up to 300 ms on macOS). The
    /// executor re-reads the window after every input, so for the inputs that fill or move content it asks for the
    /// answer as soon as the input is delivered (`post_action_wait: "none"`, Cua 0.73.0 on); the engine's watch and its
    /// focus-steal guard keep running after it answers. Clicks and keys keep the wait: they are what opens menus,
    /// alerts, and panels, and the executor looks for a new popup window only once, so the wait is what lets it see one
    /// that comes up a moment after the input (design 8.7).
    static let answeredWithoutWaiting: Set<String> = ["set_value", "type_text", "scroll"]

    static func forCall(_ tool: String, _ arguments: [String: JSONValue]) -> [String: JSONValue] {
        guard answeredWithoutWaiting.contains(tool) else { return arguments }
        return arguments.merging(["post_action_wait": .string("none")]) { _, new in new }
    }
}

enum PickyCuaDriverError: Error, Equatable, LocalizedError {
    case engineUnavailable(String)
    /// Nothing reached the engine: the socket is missing or refused the connection. Safe to repeat.
    case connectFailed(String)
    /// The connection broke after the request may have been written. The engine may have acted.
    case connectionFailed(String)
    case timedOut(tool: String)
    case malformedReply(String)
    case engineError(String)
    /// The engine process restarted while a run was active: its sessions, windows, and snapshots are gone.
    case engineRestarted

    var errorDescription: String? {
        switch self {
        case .engineUnavailable(let detail): "The device control engine is unavailable: \(detail)"
        case .connectFailed(let detail): "Could not reach the device control engine: \(detail)"
        case .connectionFailed(let detail): "Lost the connection to the device control engine: \(detail)"
        case .timedOut(let tool): "The device control engine did not answer \(tool) in time."
        case .malformedReply(let detail): "The device control engine sent an unreadable reply: \(detail)"
        case .engineError(let detail): "The device control engine reported an error: \(detail)"
        case .engineRestarted: "The device control engine restarted during this run, so Picky stopped it. Part of the run may have happened."
        }
    }
}

/// What the executor needs from the engine. Tests use a scripted fake.
protocol PickyCuaDriverCalling: AnyObject {
    func call(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult
    /// Changes every time the engine process starts anew. A fake that never restarts keeps the default.
    @MainActor var engineGeneration: Int { get }
}

extension PickyCuaDriverCalling {
    @MainActor var engineGeneration: Int { 0 }
}

struct PickyCuaDriverClient: Sendable {
    let socketPath: String

    nonisolated static func decodeReply(_ line: Data) throws -> PickyCuaToolResult {
        guard let object = try? JSONDecoder().decode([String: JSONValue].self, from: line) else {
            throw PickyCuaDriverError.malformedReply(String(decoding: line.prefix(200), as: UTF8.self))
        }
        guard case .bool(let ok)? = object["ok"] else { throw PickyCuaDriverError.malformedReply("missing ok") }
        guard ok else {
            let detail: String
            if case .string(let error)? = object["error"] { detail = error } else { detail = "unspecified" }
            throw PickyCuaDriverError.engineError(detail)
        }
        guard case .object(let result)? = object["result"] else { throw PickyCuaDriverError.malformedReply("missing result") }
        var text = ""
        if case .array(let content)? = result["content"] {
            text = content.compactMap { item -> String? in
                if case .object(let entry) = item, case .string(let value)? = entry["text"] { return value }
                return nil
            }.joined(separator: "\n")
        }
        var structured: [String: JSONValue] = [:]
        if case .object(let value)? = result["structuredContent"] { structured = value }
        var isError = false
        if case .bool(let flag)? = result["isError"] { isError = flag }
        // Cua 0.38 can leave `isError` out of a refusal (seen on a browser bind in a session that already had
        // calls, 2026-10-30); its `status` still says it, so a refusal is never read as a success.
        if case .string("refused")? = structured["status"] { isError = true }
        // A browser input the engine could not finish answers with only `effect: "refused"` and an `error` object
        // (measured 2026-10-30 on a click that opened a page dialog).
        if case .string("refused")? = structured["effect"], case .object? = structured["error"] { isError = true }
        return PickyCuaToolResult(isError: isError, text: text, structured: structured)
    }

    nonisolated static func requestLine(tool: String, arguments: [String: JSONValue]) throws -> Data {
        var data = try JSONEncoder().encode(JSONValue.object([
            "method": .string("call"), "name": .string(tool), "args": .object(arguments),
        ]))
        data.append(0x0A)
        return data
    }

    func call(_ tool: String, arguments: [String: JSONValue], timeout: TimeInterval) async throws -> PickyCuaToolResult {
        let request = try Self.requestLine(tool: tool, arguments: arguments)
        let path = socketPath
        // The socket calls block; keep them off the main actor on a plain queue.
        let reply: Data = try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    continuation.resume(returning: try Self.roundTrip(path: path, request: request, timeout: timeout, tool: tool))
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
        return try Self.decodeReply(reply)
    }

    /// True when something accepts connections on the socket. Used to wait for the daemon.
    nonisolated static func canConnect(path: String) -> Bool {
        guard let descriptor = try? connect(path: path) else { return false }
        close(descriptor)
        return true
    }

    /// Opens the connection. A local socket answers at once, so there is no connect timeout; every
    /// failure here is `connectFailed`, because no request has been written yet.
    nonisolated private static func connect(path: String) throws -> Int32 {
        let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        guard descriptor >= 0 else { throw PickyCuaDriverError.connectFailed("socket() failed: errno \(errno)") }
        var noSigPipe: Int32 = 1
        setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let capacity = MemoryLayout.size(ofValue: address.sun_path)
        guard path.utf8.count < capacity else {
            close(descriptor)
            throw PickyCuaDriverError.connectFailed("socket path is longer than \(capacity - 1) bytes")
        }
        withUnsafeMutableBytes(of: &address.sun_path) { buffer in
            buffer.copyBytes(from: Array(path.utf8) + [0])
        }
        let connected = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard connected == 0 else {
            let code = errno
            close(descriptor)
            throw PickyCuaDriverError.connectFailed("connect() failed: errno \(code)")
        }
        return descriptor
    }

    nonisolated private static func setTimeout(_ descriptor: Int32, _ option: Int32, seconds: TimeInterval) {
        var value = timeval(tv_sec: Int(seconds), tv_usec: Int32((seconds - floor(seconds)) * 1_000_000))
        setsockopt(descriptor, SOL_SOCKET, option, &value, socklen_t(MemoryLayout<timeval>.size))
    }

    nonisolated private static func roundTrip(path: String, request: Data, timeout: TimeInterval, tool: String) throws -> Data {
        let descriptor = try connect(path: path)
        defer { close(descriptor) }
        setTimeout(descriptor, SO_SNDTIMEO, seconds: min(timeout, 10))
        setTimeout(descriptor, SO_RCVTIMEO, seconds: timeout)

        var offset = 0
        try request.withUnsafeBytes { (buffer: UnsafeRawBufferPointer) in
            while offset < buffer.count {
                let written = send(descriptor, buffer.baseAddress! + offset, buffer.count - offset, 0)
                if written < 0 {
                    if errno == EINTR { continue }
                    throw errno == EAGAIN
                        ? PickyCuaDriverError.timedOut(tool: tool)
                        : PickyCuaDriverError.connectionFailed("write failed: errno \(errno)")
                }
                offset += written
            }
        }

        var reply = Data()
        var chunk = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let count = chunk.withUnsafeMutableBytes { recv(descriptor, $0.baseAddress, $0.count, 0) }
            if count < 0 {
                if errno == EINTR { continue }
                throw (errno == EAGAIN || errno == EWOULDBLOCK)
                    ? PickyCuaDriverError.timedOut(tool: tool)
                    : PickyCuaDriverError.connectionFailed("read failed: errno \(errno)")
            }
            if count == 0 { break }
            // One reply is one line: stop at the first newline and ignore anything after it.
            if let newline = chunk[0..<count].firstIndex(of: 0x0A) {
                reply.append(contentsOf: chunk[0..<newline])
                break
            }
            reply.append(contentsOf: chunk[0..<count])
        }
        guard !reply.isEmpty else { throw PickyCuaDriverError.connectionFailed("the engine closed the connection without a reply") }
        return reply
    }
}
