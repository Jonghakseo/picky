//
//  PickyAppChildHostGuard.swift
//  Picky
//
//  An app whose own Host cannot run because another Picky's Host holds the support folder (docs/host-background-mode.md):
//  a development build next to a release build that keeps its Host running, two builds both starting their own, or a
//  background app next to another app's child Host. Both use the same support folder and port, and stopping the other
//  Host would cut the user's running Pickles, so the app never stops it by itself. The launcher ends in a failure the
//  status panel shows: for a background Host, with a confirmed action to stop that work and start; for another app's
//  own Host, with quitting that app as the way out.
//

import Foundation

enum PickyAppChildHostGuard {
    /// The exit code of an app-mode Host that found another Host holding the support folder (agentd's
    /// `HOST_ALREADY_RUNNING_EXIT_CODE`). The launcher does not restart it: it would find the same Host.
    nonisolated static let supportFolderBusyExitCode: Int32 = 73
    /// The first word of the one stderr line such a Host writes, followed by a JSON `HostHolder` (agentd's
    /// `HOST_ALREADY_RUNNING_MARKER`).
    nonisolated static let supportFolderBusyMarker = "picky-host-already-running"

    /// The Host that holds this support folder now, if one runs: a process that is a Host and that its connection file names.
    /// A file whose pid is gone, or runs something else now, was left by a Host that crashed and holds nothing.
    static func runningHost(
        appSupportRoot: URL,
        fileManager: FileManager = .default,
        processes: PickyProcessProbing
    ) -> PickyHostConnectionRecord? {
        PickySupportFolderHost.current(appSupportRoot: appSupportRoot, fileManager: fileManager, processes: processes).record
    }

    /// The holder a `picky-host-already-running {json}` line names, among `stderr`'s lines.
    static func holder(fromStderr stderr: String) -> PickyHostHolder? {
        for line in stderr.split(whereSeparator: \.isNewline).reversed() {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard trimmed.hasPrefix(supportFolderBusyMarker + " ") else { continue }
            let json = trimmed.dropFirst(supportFolderBusyMarker.count + 1)
            return try? JSONDecoder().decode(PickyHostHolder.self, from: Data(json.utf8))
        }
        return nil
    }
}

/// What is known of the Host that holds the support folder. Every field may be missing (only the port told).
struct PickyHostHolder: Decodable, Equatable {
    var pid: Int32?
    /// `app` or `background`.
    var lifetime: String?
    var buildId: String?

    init(pid: Int32? = nil, lifetime: String? = nil, buildId: String? = nil) {
        self.pid = pid
        self.lifetime = lifetime
        self.buildId = buildId
    }

    init(_ record: PickyHostConnectionRecord) {
        self.init(pid: record.pid, lifetime: record.hostLifetime, buildId: record.hostBuildId)
    }

    var isBackground: Bool { lifetime == PickyHostLifetimeMode.background.hostLifetimeValue }
}

/// Who holds the support folder now, read once from its two files: the connection file (`agentd-connection.json`) and the Host's lock
/// (`Host/host.pid`). The one place the app answers "is a Host running here, and is it this app's": the app-child guard, the
/// background connector's readiness waits, its stops, and the update's check all read it.
struct PickySupportFolderHost: Equatable {
    /// The connection file, when the pid it names runs a Host. A file whose pid is gone, or runs something else now, was left by a
    /// Host that crashed and holds nothing.
    var record: PickyHostConnectionRecord?
    /// `host.pid`, when that pid runs a Host: a Host that took the folder may not have written its connection file yet.
    var pidFileHost: Int32?

    static func current(appSupportRoot: URL, fileManager: FileManager = .default, processes: PickyProcessProbing) -> Self {
        let record = (try? PickyHostConnectionRecordReader.read(appSupportRoot: appSupportRoot, fileManager: fileManager).get())
            .flatMap { processes.isRunningHost(pid: $0.pid) ? $0 : nil }
        let url = appSupportRoot.appendingPathComponent("Host/host.pid")
        let pid = fileManager.contents(atPath: url.path)
            .flatMap { String(data: $0, encoding: .utf8) }
            .flatMap { Int32($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        return PickySupportFolderHost(record: record, pidFileHost: pid.flatMap { processes.isRunningHost(pid: $0) ? $0 : nil })
    }

    /// The running Host is this app's: it holds `token`.
    func ours(token: String) -> PickyHostConnectionRecord? {
        record.flatMap { $0.token == token ? $0 : nil }
    }

    /// The running Host is another Picky's: it holds another token.
    func anotherPickys(token: String) -> PickyHostConnectionRecord? {
        record.flatMap { $0.token != token ? $0 : nil }
    }

    /// A Host that only its lock names, and that is not another Picky's announced Host: this app's, just started by launchd.
    func unannouncedHost(token: String) -> Int32? {
        guard let pidFileHost, anotherPickys(token: token)?.pid != pidFileHost else { return nil }
        return pidFileHost
    }
}
