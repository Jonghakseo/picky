import Darwin
import Foundation
import Testing
@testable import Picky

/// The engine process and its leftovers, without the real engine: a shell script stands in for the
/// binary, and the engine's socket is a listener the test owns.
@MainActor
struct PickyCuaDriverProcessTests {
    /// A Unix socket listener that, per connection, reads one request line and closes without answering.
    private final class DropsAfterOneLine: @unchecked Sendable {
        private let path: String
        private let startedMarker: String
        private let lock = NSLock()
        private var listener: Int32 = -1
        private var stopped = false
        private var accepted = 0
        private var requests: [String] = []
        /// When set, every request after the startup probe gets this reply line instead of a dropped connection.
        private let reply: String?

        init(path: String, startedMarker: String, reply: String? = nil) {
            self.path = path
            self.startedMarker = startedMarker
            self.reply = reply
        }

        var connections: Int { lock.withLock { accepted } }
        var lines: [String] { lock.withLock { requests } }

        /// Binds once the stand-in engine has started: the process removes a stale socket just before it spawns
        /// the engine, so a listener bound any earlier would be unlinked.
        func start() {
            Thread.detachNewThread { [self] in
                while !lock.withLock({ stopped }) {
                    if listener < 0, FileManager.default.fileExists(atPath: startedMarker) { bind() }
                    if listener >= 0 { acceptOne() } else { usleep(10_000) }
                }
                if listener >= 0 { close(listener) }
            }
        }

        func stop() { lock.withLock { stopped = true } }

        private func bind() {
            let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
            var address = sockaddr_un()
            address.sun_family = sa_family_t(AF_UNIX)
            withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8) + [0]) }
            let bound = withUnsafePointer(to: &address) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
            }
            guard bound == 0, listen(descriptor, 8) == 0 else { close(descriptor); return }
            var timeout = timeval(tv_sec: 0, tv_usec: 50_000)
            setsockopt(descriptor, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
            listener = descriptor
        }

        private func acceptOne() {
            let client = accept(listener, nil, nil)
            guard client >= 0 else { return }
            lock.withLock { accepted += 1 }
            var data = Data()
            var byte: UInt8 = 0
            while recv(client, &byte, 1, 0) == 1, byte != 0x0A { data.append(byte) }
            lock.withLock { requests.append(String(decoding: data, as: UTF8.self)) }
            if let reply, !data.isEmpty { _ = Array((reply + "\n").utf8).withUnsafeBytes { send(client, $0.baseAddress, $0.count, 0) } }
            close(client)
        }
    }

    @Test func aRequestThatWasWrittenBeforeTheConnectionDroppedIsNotSentAgain() async throws {
        let root = URL(fileURLWithPath: "/tmp/pcua-\(UUID().uuidString.prefix(8))", isDirectory: true)
        let binary = root.appendingPathComponent("fake-engine")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let marker = root.appendingPathComponent("started").path
        try "#!/bin/sh\ntouch '\(marker)'\nexec /bin/sleep 300\n".write(to: binary, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: binary.path)
        defer { try? FileManager.default.removeItem(at: root) }

        let plan = PickyCuaDriverLaunchPlan(executableURL: binary, supportRoot: root, hostBundleID: "com.example.picky")
        let engine = DropsAfterOneLine(path: plan.socketPath, startedMarker: marker)
        engine.start()
        defer { engine.stop() }
        let process = PickyCuaDriverProcess(locate: { binary }, supportRoot: root, hostBundleID: "com.example.picky")
        defer { process.stop() }

        // The click is written; the engine closes the connection without a reply. A repeat could click twice.
        await #expect(throws: PickyCuaDriverError.self) {
            _ = try await process.call("click", arguments: ["pid": .number(1)], timeout: 5)
        }

        #expect(engine.lines.filter { $0.contains("\"click\"") }.count == 1)
        // The startup probe is the only other connection; nothing came after the failed request.
        let after = engine.connections
        try await Task.sleep(for: .milliseconds(300))
        #expect(engine.connections == after)
        #expect(process.isRunning)
    }

    /// 2026-10-30: Chrome asked "Allow remote debugging?" again and again, because the engine stopped after five idle
    /// minutes and every new engine is a new browser connection. Attached to the user's browser, it stays longer.
    @Test func anEngineAttachedToTheUsersBrowserOutlivesTheShortIdleStop() async throws {
        func runningAfterIdle(attachingTheUsersBrowser: Bool) async throws -> Bool {
            let root = URL(fileURLWithPath: "/tmp/pcua-\(UUID().uuidString.prefix(8))", isDirectory: true)
            let binary = root.appendingPathComponent("fake-engine")
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            let marker = root.appendingPathComponent("started").path
            try "#!/bin/sh\ntouch '\(marker)'\nexec /bin/sleep 300\n".write(to: binary, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: binary.path)
            defer { try? FileManager.default.removeItem(at: root) }
            let plan = PickyCuaDriverLaunchPlan(executableURL: binary, supportRoot: root, hostBundleID: "com.example.picky")
            let engine = DropsAfterOneLine(path: plan.socketPath, startedMarker: marker, reply: #"{"ok":true,"result":{"content":[],"structuredContent":{"status":"ok"}}}"#)
            engine.start()
            defer { engine.stop() }
            let process = PickyCuaDriverProcess(
                locate: { binary }, supportRoot: root, hostBundleID: "com.example.picky", idleTimeout: 0.3, userBrowserIdleTimeout: 30
            )
            defer { process.stop() }
            var arguments: [String: JSONValue] = ["pid": .number(1), "window_id": .number(2)]
            if attachingTheUsersBrowser { arguments["strategy"] = .object(["kind": .string("existing_profile")]) }
            _ = try await process.call("browser_prepare", arguments: arguments, timeout: 5)
            try await Task.sleep(for: .milliseconds(1200))
            return process.isRunning
        }
        #expect(try await runningAfterIdle(attachingTheUsersBrowser: false) == false)
        #expect(try await runningAfterIdle(attachingTheUsersBrowser: true) == true)
    }

    // MARK: Browser leftovers

    private func reaper(_ alive: Set<Int>, lines: [Int: String], log: Log) -> PickyCuaBrowserOrphanReaper {
        let record = FileManager.default.temporaryDirectory.appendingPathComponent("picky-reaper-\(UUID().uuidString).json")
        var reaper = PickyCuaBrowserOrphanReaper(recordURL: record)
        reaper.commandLine = { lines[$0] }
        reaper.isAlive = { pid in alive.contains(pid) && !log.killed.contains(pid) }
        reaper.terminate = { pid, signal in log.killed.append(pid); log.signals.append(signal) }
        reaper.removeProfile = { log.removed.append($0) }
        reaper.pause = {}
        return reaper
    }

    private final class Log {
        var killed: [Int] = []
        var signals: [Int32] = []
        var removed: [String] = []
    }

    private let profile = "/Users/me/Library/Application Support/CuaDriver/BrowserProfiles/isolated-1234-abcd"

    @Test func onlyABrowserThatIsStillAliveAndCarriesTheEnginesProfileIsStoppedAndItsProfileRemoved() {
        let log = Log()
        let lines = [
            10: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=0 --user-data-dir=\(profile) --no-first-run about:blank",
            // The pid was recycled by something else.
            11: "/usr/bin/vim notes.txt",
            // The user's own Chrome, which a recycled pid could also become.
            12: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/me/Library/Application Support/Google/Chrome",
        ]
        let reaper = reaper([10, 11, 12], lines: lines, log: log)
        for pid in [10, 11, 12, 13] { reaper.record(pid: pid) }
        reaper.record(pid: 10)
        #expect(reaper.recordedPIDs() == [10, 11, 12, 13])

        let stopped = reaper.reap()

        #expect(stopped == [10])
        #expect(log.killed == [10])
        #expect(log.removed == [profile])
        #expect(reaper.recordedPIDs().isEmpty)
    }

    @Test func aBrowserThatIgnoresTheTermSignalIsKilled() {
        let log = Log()
        var stubborn = reaper([10], lines: [10: "chrome --user-data-dir=\(profile) --x"], log: log)
        stubborn.isAlive = { _ in true }
        stubborn.terminationPolls = 2
        stubborn.record(pid: 10)

        _ = stubborn.reap()

        #expect(log.signals == [SIGTERM, SIGKILL])
    }

    @Test func aProfilePathIsTakenOnlyWhenItIsTheEnginesIsolatedOne() {
        #expect(PickyCuaBrowserOrphanReaper.profilePath(inCommandLine: "chrome --user-data-dir=\(profile) --no-first-run") == profile)
        #expect(PickyCuaBrowserOrphanReaper.profilePath(inCommandLine: "chrome --user-data-dir=\(profile)") == profile)
        #expect(PickyCuaBrowserOrphanReaper.profilePath(inCommandLine: "chrome --user-data-dir=/Users/me/Library/Application Support/Google/Chrome --x") == nil)
        #expect(PickyCuaBrowserOrphanReaper.profilePath(inCommandLine: "chrome --no-first-run") == nil)
    }
}
