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

/// Whether a process still exists. A seam so tests decide which Host is alive.
protocol PickyProcessProbing {
    func isAlive(pid: Int32) -> Bool
    func signal(pid: Int32, _ signal: Int32)
}

struct PickyDarwinProcessProbe: PickyProcessProbing {
    func isAlive(pid: Int32) -> Bool {
        guard pid > 0 else { return false }
        // EPERM means the process exists but belongs to someone else.
        return Darwin.kill(pid, 0) == 0 || errno == EPERM
    }

    func signal(pid: Int32, _ signal: Int32) {
        guard pid > 0 else { return }
        _ = Darwin.kill(pid, signal)
    }
}
