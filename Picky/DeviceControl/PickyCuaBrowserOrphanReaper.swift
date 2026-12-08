//
//  PickyCuaBrowserOrphanReaper.swift
//  Picky
//
//  The isolated Chromium the engine launches for a run belongs to the engine's session and normally
//  ends with it. Measured on 0.38.0: killing the engine with SIGKILL leaves that Chromium running under
//  launchd with its profile on disk. The app therefore records each `prepared_pid` it sees and, the
//  next time the engine starts or the app ends, stops the ones still alive that are provably the
//  engine's (the command line carries its driver-owned profile path), and removes their profiles.
//

import Foundation

struct PickyCuaBrowserOrphanReaper {
    /// Every isolated profile the engine creates lives under this path.
    nonisolated static let profileMarker = "/CuaDriver/BrowserProfiles/isolated-"

    let recordURL: URL
    var commandLine: (Int) -> String? = Self.commandLine(ofProcess:)
    var isAlive: (Int) -> Bool = { kill(pid_t($0), 0) == 0 }
    var terminate: (Int, Int32) -> Void = { pid, signal in _ = kill(pid_t(pid), signal) }
    var removeProfile: (String) -> Void = { try? FileManager.default.removeItem(atPath: $0) }
    var pause: () -> Void = { usleep(250_000) }
    /// How many pauses a process gets to exit after SIGTERM before it is killed (about two seconds in all).
    var terminationPolls = 8

    init(recordURL: URL) {
        self.recordURL = recordURL
    }

    func recordedPIDs() -> [Int] {
        guard let data = try? Data(contentsOf: recordURL), let pids = try? JSONDecoder().decode([Int].self, from: data) else { return [] }
        return pids
    }

    func record(pid: Int) {
        var pids = recordedPIDs()
        guard !pids.contains(pid) else { return }
        pids.append(pid)
        write(pids)
    }

    /// Stops recorded browsers that outlived their engine. A pid that is gone, or that now belongs to
    /// something that is not the engine's browser, is only dropped from the record. Returns the pids stopped.
    @discardableResult
    func reap() -> [Int] {
        let pids = recordedPIDs()
        guard !pids.isEmpty else { return [] }
        var stopped: [Int] = []
        for pid in pids where isAlive(pid) {
            guard let line = commandLine(pid), line.contains(Self.profileMarker) else { continue }
            terminate(pid, SIGTERM)
            var polls = 0
            while isAlive(pid), polls < terminationPolls {
                pause()
                polls += 1
            }
            if isAlive(pid) { terminate(pid, SIGKILL) }
            if let profile = Self.profilePath(inCommandLine: line) { removeProfile(profile) }
            stopped.append(pid)
        }
        write([])
        return stopped
    }

    /// `--user-data-dir=<path>`, where the path may hold spaces; it ends at the next ` --` flag. Only a
    /// driver-owned isolated profile is returned.
    nonisolated static func profilePath(inCommandLine line: String) -> String? {
        guard let flag = line.range(of: "--user-data-dir=") else { return nil }
        let rest = line[flag.upperBound...]
        let path = rest.range(of: " --").map { String(rest[..<$0.lowerBound]) } ?? String(rest)
        let last = (path as NSString).lastPathComponent
        guard path.contains(profileMarker), last.hasPrefix("isolated-"), !last.contains("..") else { return nil }
        return path
    }

    private func write(_ pids: [Int]) {
        try? FileManager.default.createDirectory(at: recordURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        guard let data = try? JSONEncoder().encode(pids) else { return }
        try? data.write(to: recordURL, options: .atomic)
    }

    nonisolated static func commandLine(ofProcess pid: Int) -> String? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/ps")
        process.arguments = ["-p", String(pid), "-o", "command="]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return nil }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        let text = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }
}
