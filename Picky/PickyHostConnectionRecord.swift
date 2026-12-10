//
//  PickyHostConnectionRecord.swift
//  Picky
//
//  The Host's `agentd-connection.json` as the app's background mode reads it: where a running Host listens, its token, its
//  process, and which build and lifetime it runs (docs/host-background-mode.md). The Host writes the file (mode 0600) once
//  it listens and removes it when it stops, so a file whose process is gone was left by a Host that crashed.
//

import Darwin
import Foundation

struct PickyHostConnectionRecord: Decodable, Equatable {
    var token: String
    var port: Int
    var pid: Int32
    var hostBuildId: String?
    var hostLifetime: String?
    var hostRunId: String?

    init(token: String, port: Int, pid: Int32, hostBuildId: String? = nil, hostLifetime: String? = nil, hostRunId: String? = nil) {
        self.token = token
        self.port = port
        self.pid = pid
        self.hostBuildId = hostBuildId
        self.hostLifetime = hostLifetime
        self.hostRunId = hostRunId
    }

    var endpoint: PickyHostEndpoint { PickyHostEndpoint(port: port) }

    static let fileName = "agentd-connection.json"

    static func url(appSupportRoot: URL) -> URL {
        appSupportRoot.appendingPathComponent(fileName, isDirectory: false)
    }
}

enum PickyHostConnectionRecordReadError: Error, Equatable {
    case missing
    /// Readable by other users: not trusted, its token may be known.
    case insecurePermissions
    case malformed
}

enum PickyHostConnectionRecordReader {
    static func read(appSupportRoot: URL, fileManager: FileManager = .default) -> Result<PickyHostConnectionRecord, PickyHostConnectionRecordReadError> {
        let fileURL = PickyHostConnectionRecord.url(appSupportRoot: appSupportRoot)
        guard let attributes = try? fileManager.attributesOfItem(atPath: fileURL.path) else { return .failure(.missing) }
        guard let permissions = attributes[.posixPermissions] as? NSNumber, permissions.intValue & 0o077 == 0 else {
            return .failure(.insecurePermissions)
        }
        guard let data = fileManager.contents(atPath: fileURL.path),
              let record = try? JSONDecoder().decode(PickyHostConnectionRecord.self, from: data),
              record.port > 0, record.port <= 65_535, record.pid > 0 else { return .failure(.malformed) }
        return .success(record)
    }
}

/// Whether a process still exists, and whether it is a Host. A seam so tests decide which Host is alive.
protocol PickyProcessProbing {
    func isAlive(pid: Int32) -> Bool
    /// The process runs the Host's entry (`.../host/index.js` or `.ts`). A connection file a crashed Host left names a pid that another
    /// process may use now; nothing is decided, and nothing is signalled, on the pid alone.
    func isHostProcess(pid: Int32) -> Bool
    func signal(pid: Int32, _ signal: Int32)
    /// Signals every process in the group `processGroup` leads.
    func signal(processGroup: Int32, _ signal: Int32)
    /// The process's executable (`proc_pidpath`), for telling a Host on the runtime copy from one on the app bundle.
    func executablePath(pid: Int32) -> String?
}

extension PickyProcessProbing {
    func isRunningHost(pid: Int32) -> Bool { isAlive(pid: pid) && isHostProcess(pid: pid) }
    /// Fakes that do not care: unknown, which the callers treat as "on the bundle".
    func executablePath(pid: Int32) -> String? { nil }
}

struct PickyDarwinProcessProbe: PickyProcessProbing {
    func isAlive(pid: Int32) -> Bool {
        guard pid > 0 else { return false }
        // EPERM means the process exists but belongs to someone else.
        return Darwin.kill(pid, 0) == 0 || errno == EPERM
    }

    /// Reads the process's arguments (`KERN_PROCARGS2`), which only works for this user's processes: another user's is never a Host
    /// of this app. The same rule as agentd's `isHostProcess`.
    func isHostProcess(pid: Int32) -> Bool {
        guard let arguments = Self.arguments(of: pid) else { return false }
        return arguments.dropFirst().contains { Self.isHostEntry($0) }
    }

    func signal(pid: Int32, _ signal: Int32) {
        guard pid > 0 else { return }
        _ = Darwin.kill(pid, signal)
    }

    func signal(processGroup: Int32, _ signal: Int32) {
        guard processGroup > 1 else { return }
        _ = Darwin.killpg(processGroup, signal)
    }

    func executablePath(pid: Int32) -> String? {
        guard pid > 0 else { return nil }
        var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
        let length = proc_pidpath(pid, &buffer, UInt32(buffer.count))
        return length > 0 ? String(cString: buffer) : nil
    }

    static func isHostEntry(_ argument: String) -> Bool {
        argument.range(of: #"[/\\]host[/\\]index\.(js|ts)$"#, options: .regularExpression) != nil
    }

    /// argv of `pid`: `KERN_PROCARGS2` is argc, the executable path, padding, then argc strings (and the environment after them).
    static func arguments(of pid: Int32) -> [String]? {
        guard pid > 0 else { return nil }
        var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
        var size = 0
        guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > MemoryLayout<Int32>.size else { return nil }
        var buffer = [UInt8](repeating: 0, count: size)
        guard sysctl(&mib, 3, &buffer, &size, nil, 0) == 0, size > MemoryLayout<Int32>.size else { return nil }
        let argc = buffer.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }
        var index = MemoryLayout<Int32>.size
        // The executable path, then the NUL padding before argv[0].
        while index < size, buffer[index] != 0 { index += 1 }
        while index < size, buffer[index] == 0 { index += 1 }
        var arguments: [String] = []
        while index < size, arguments.count < argc {
            let start = index
            while index < size, buffer[index] != 0 { index += 1 }
            arguments.append(String(decoding: buffer[start..<index], as: UTF8.self))
            index += 1
        }
        return arguments
    }
}
