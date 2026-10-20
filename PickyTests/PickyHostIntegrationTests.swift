//
//  PickyHostIntegrationTests.swift
//  PickyTests
//
//  The only test that runs the real Host with real daemons under the app's own launcher. Everything
//  else about the Host uses fakes on one side or the other, so the pieces that only exist between
//  the app and Node (the entry the launcher runs, the endpoint line, the bearer token, the spawn and
//  release round trip, and the shutdown inside the 2 s the app allows) are unproven there.
//
//  Opt-in, because it spawns Node (through pnpm and tsx) and binds ports:
//
//    TEST_RUNNER_PICKY_HOST_INTEGRATION=1 xcodebuild ... test \
//      -only-testing:PickyTests/PickyHostIntegrationTests
//
//  It never touches the user's Picky: a free primary port (never 17631 or 17640), the mock runtime,
//  and a throwaway application support directory.
//

import Darwin
import Foundation
import Testing

@testable import Picky

private enum HostIntegrationSwitch {
    static let environmentKey = "PICKY_HOST_INTEGRATION"
    static var isEnabled: Bool { ProcessInfo.processInfo.environment[environmentKey] == "1" }
}

private enum HostIntegrationSupport {
    /// `<repo>/PickyTests/<this file>` -> `<repo>`.
    static func repositoryRoot(filePath: String = #filePath) -> URL {
        URL(fileURLWithPath: filePath).deletingLastPathComponent().deletingLastPathComponent()
    }

    /// A port nobody is listening on right now, picked by binding to 0.
    static func freeLoopbackPort() -> Int? {
        for _ in 0..<20 {
            guard let port = bindEphemeralPort(), port != 17631, port != 17640 else { continue }
            return port
        }
        return nil
    }

    private static func bindEphemeralPort() -> Int? {
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return nil }
        defer { close(descriptor) }
        var address = loopbackAddress(port: 0)
        let bound = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bound == 0 else { return nil }
        var assigned = sockaddr_in()
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let read = withUnsafeMutablePointer(to: &assigned) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(descriptor, $0, &length) }
        }
        guard read == 0 else { return nil }
        return Int(UInt16(bigEndian: assigned.sin_port))
    }

    /// True while something accepts TCP on 127.0.0.1:port.
    static func portAcceptsConnections(_ port: Int) -> Bool {
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return false }
        defer { close(descriptor) }
        var address = loopbackAddress(port: port)
        let result = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return result == 0
    }

    private static func loopbackAddress(port: Int) -> sockaddr_in {
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = UInt16(port).bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        return address
    }

    static func isAlive(_ pid: Int) -> Bool {
        guard pid > 0 else { return false }
        return kill(pid_t(pid), 0) == 0 || errno == EPERM
    }

    /// The pids the Host recorded for what it started (`<app support>/Host/daemons.json`).
    struct RecordedProcesses {
        var host: Int
        var primary: Int?
        var children: [String: Int]
    }

    static func recordedProcesses(appSupportRoot: URL) -> RecordedProcesses? {
        let url = appSupportRoot.appendingPathComponent("Host/daemons.json")
        guard let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let host = object["hostPid"] as? Int else { return nil }
        let primary = (object["primary"] as? [String: Any])?["pid"] as? Int
        var children: [String: Int] = [:]
        for child in object["children"] as? [[String: Any]] ?? [] {
            if let sessionId = child["sessionId"] as? String, let pid = child["pid"] as? Int { children[sessionId] = pid }
        }
        return RecordedProcesses(host: host, primary: primary, children: children)
    }
}

@MainActor
private func waitUntil(
    _ description: String,
    timeout: TimeInterval = 60,
    condition: @MainActor () -> Bool
) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if condition() { return }
        try await Task.sleep(nanoseconds: 50_000_000)
    }
    Issue.record("Timed out after \(Int(timeout))s waiting for: \(description)")
    throw CancellationError()
}

@MainActor
private final class LineRecorder {
    private(set) var lines: [String] = []
    func record(_ line: String) { lines.append(line) }
}

@MainActor
@Suite(.serialized)
struct PickyHostIntegrationTests {
    @Test(.enabled(if: HostIntegrationSwitch.isEnabled), .timeLimit(.minutes(3)))
    func theLauncherRunsTheHostWhichSpawnsAndReleasesAChildAndLeavesNothingBehind() async throws {
        let agentdRoot = HostIntegrationSupport.repositoryRoot().appendingPathComponent("agentd", isDirectory: true)
        let hostEntry = agentdRoot.appendingPathComponent("src/host/index.ts")
        try #require(FileManager.default.fileExists(atPath: hostEntry.path), "Missing \(hostEntry.path)")

        let primaryPort = try #require(HostIntegrationSupport.freeLoopbackPort(), "No free loopback port")
        let appSupportRoot = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("picky-host-integration-\(UUID().uuidString)", isDirectory: true)
        let piAgentDir = appSupportRoot.appendingPathComponent("pi-agent", isDirectory: true)
        let childCwd = appSupportRoot.appendingPathComponent("workspace", isDirectory: true)
        for directory in [appSupportRoot, piAgentDir, childCwd] {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        }

        // The production launcher with the development entry (`pnpm exec tsx src/host/index.ts`), the
        // mock runtime, and this repository's agentd tree.
        var environment = ProcessInfo.processInfo.environment
        environment["PICKY_AGENTD_ROOT"] = agentdRoot.path
        environment["PICKY_AGENTD_RUNTIME"] = "mock"
        environment["PICKY_HOST_PORT"] = "0"
        environment.removeValue(forKey: "PICKY_AGENTD_PORT")
        environment["PATH"] = PickyAgentDaemonConfiguration.augmentedExecutablePATH(from: environment)
        let token = UUID().uuidString
        var configuration = PickyAgentDaemonConfiguration.development(
            port: primaryPort,
            token: token,
            appSupportRoot: appSupportRoot,
            defaultCwd: childCwd.path,
            mainAgentCwd: childCwd.path,
            piCodingAgentDir: piAgentDir.path,
            environment: environment,
            bundleResourceURL: nil
        )
        configuration.baseEnvironment = environment
        #expect(configuration.arguments.suffix(2) == ["tsx", "src/host/index.ts"])

        let recorder = LineRecorder()
        let launcher = PickyAgentDaemonLauncher(
            configuration: configuration,
            stdoutLineObserver: { recorder.record($0) }
        )
        let hostClient = PickyHostClient(configuration: PickyHostClient.Configuration(token: token))
        var recorded: HostIntegrationSupport.RecordedProcesses?
        defer {
            hostClient.stop()
            launcher.stopAndWaitForExit()
            // Safety net: never leave a process of this test behind, whatever failed above.
            if let processes = recorded ?? HostIntegrationSupport.recordedProcesses(appSupportRoot: appSupportRoot) {
                for pid in [processes.host] + (processes.primary.map { [$0] } ?? []) + Array(processes.children.values)
                where HostIntegrationSupport.isAlive(pid) && pid != Int(ProcessInfo.processInfo.processIdentifier) {
                    kill(pid_t(pid), SIGKILL)
                }
            }
            try? FileManager.default.removeItem(at: appSupportRoot)
        }

        // 1. The Host starts, tells the launcher where it listens, and starts the primary.
        launcher.start()
        try await waitUntil("the Host publishes its endpoint", timeout: 90) { launcher.hostEndpoint != nil }
        let endpoint = try #require(launcher.hostEndpoint)
        try await waitUntil("the primary reports it is listening on \(primaryPort)", timeout: 90) {
            recorder.lines.contains("picky-agentd listening on 127.0.0.1:\(primaryPort)")
        }
        let hostLine = try #require(recorder.lines.firstIndex(of: "picky-host listening on 127.0.0.1:\(endpoint.port)"))
        let primaryLine = try #require(recorder.lines.firstIndex(of: "picky-agentd listening on 127.0.0.1:\(primaryPort)"))
        #expect(hostLine < primaryLine, "the Host announces itself before the primary's ready line")
        #expect(HostIntegrationSupport.portAcceptsConnections(primaryPort))

        // 2. The production Host client connects with the shared token and spawns a child.
        hostClient.setEndpoint(endpoint)
        let spawned = try await hostClient.spawnPickleDaemon(
            sessionId: "integration-pickle",
            cwd: childCwd.path,
            launch: PickyChildDaemonLaunch(piCodingAgentDir: piAgentDir.path, archivedPickleAutoDelete: false)
        )
        #expect(spawned.sessionId == "integration-pickle")
        #expect(spawned.generation == 1)
        #expect(spawned.port != primaryPort)
        #expect(HostIntegrationSupport.portAcceptsConnections(spawned.port))
        let listed = try await hostClient.listPickleDaemons()
        #expect(listed.primary?.port == primaryPort)
        #expect(listed.children.map(\.sessionId) == ["integration-pickle"])

        // 3. The child is a real daemon: connecting to it yields its hello.
        let child = WebSocketPickyAgentClient(configuration: .init(port: spawned.port, token: token))
        await child.connect()
        var sawHello = false
        let helloDeadline = Date().addingTimeInterval(30)
        helloLoop: for await event in child.events {
            if case .protocolEvent(let envelope) = event, case .hello = envelope.event {
                sawHello = true
                break helloLoop
            }
            if Date() > helloDeadline { break }
        }
        child.disconnect()
        #expect(sawHello, "the child daemon never said hello")

        recorded = HostIntegrationSupport.recordedProcesses(appSupportRoot: appSupportRoot)
        let processes = try #require(recorded, "the Host wrote no registry")
        let childPid = try #require(processes.children["integration-pickle"])
        let primaryPid = try #require(processes.primary)
        #expect(HostIntegrationSupport.isAlive(processes.host))
        #expect(HostIntegrationSupport.isAlive(childPid))
        #expect(HostIntegrationSupport.isAlive(primaryPid))

        // 4. Releasing answers once the process is really gone.
        var exits: [PickyHostDaemonExitedEvent] = []
        hostClient.onChildExited = { exits.append($0) }
        try await hostClient.releasePickleDaemon(sessionId: "integration-pickle", generation: spawned.generation)
        #expect(!HostIntegrationSupport.isAlive(childPid))
        #expect(!HostIntegrationSupport.portAcceptsConnections(spawned.port))
        try await waitUntil("the Host reports the requested exit", timeout: 10) { !exits.isEmpty }
        #expect(exits.first?.sessionId == "integration-pickle")
        #expect(exits.first?.requested == true)

        // 5. Stopping the launcher stops the Host and everything it started, inside the app's 2 s.
        let stoppedAt = Date()
        launcher.stopAndWaitForExit()
        let elapsed = Date().timeIntervalSince(stoppedAt)
        #expect(elapsed < 2.5, "stopping took \(elapsed)s")
        try await waitUntil("every process of the test is gone", timeout: 5) {
            !HostIntegrationSupport.isAlive(processes.host)
                && !HostIntegrationSupport.isAlive(primaryPid)
                && !HostIntegrationSupport.isAlive(childPid)
        }
        #expect(!HostIntegrationSupport.portAcceptsConnections(primaryPort))
        #expect(!HostIntegrationSupport.portAcceptsConnections(endpoint.port))
        #expect(launcher.hostEndpoint == nil)
    }
}
