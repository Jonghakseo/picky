//
//  PickyAgentDaemonLaunchTypes.swift
//  Picky
//
//  Small values and the process seam the daemon launcher (`PickyAgentDaemonLauncher.swift`) works with: where the Host listens,
//  which Node a launch uses, and the runner that starts the app-child Host.
//

import Foundation

/// Where the Host (`picky-host listening on 127.0.0.1:<port>`) accepts its control socket. The
/// launcher publishes it once the Host prints that line; the Host client connects to it.
struct PickyHostEndpoint: Equatable {
    var host = "127.0.0.1"
    var port: Int

    /// The Host lifecycle protocol (spawn and release Pickle daemons).
    var controlURL: URL { url(path: "/host") }

    /// The session endpoint: behaves like one agentd daemon (docs/multi-platform-plan.md 6.3).
    var sessionURL: URL { url(path: "/") }

    private func url(path: String) -> URL {
        var components = URLComponents()
        components.scheme = "ws"
        components.host = host
        components.port = port
        components.path = path
        return components.url!
    }

    /// Parses the Host's readiness line. The primary's own `picky-agentd listening` line is not one.
    static func parse(line: String) -> PickyHostEndpoint? {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        let prefix = "picky-host listening on "
        guard trimmed.hasPrefix(prefix) else { return nil }
        let endpoint = trimmed.dropFirst(prefix.count)
        guard let colonIndex = endpoint.lastIndex(of: ":"),
              let port = Int(endpoint[endpoint.index(after: colonIndex)...]),
              port > 0, port <= 65_535 else { return nil }
        return PickyHostEndpoint(host: String(endpoint[..<colonIndex]), port: port)
    }
}

enum PickyResolvedNodeExecutable: Equatable {
    /// Spawn an executable by absolute path, bypassing `/usr/bin/env` and PATH lookup.
    case absolute(URL, source: Source)
    /// Preserve the historical launch path where `/usr/bin/env` finds `node` on PATH.
    case viaEnv

    enum Source: String, Equatable {
        case override
        case bundled
    }
}

enum PickyNodeSource: String, Codable, Equatable {
    /// PICKY_NODE_PATH override.
    case override
    /// app Resources/agentd-runtime/bin/node.
    case bundled
    /// `/usr/bin/env` resolves node from PATH.
    case external
    /// Node is not the direct executable for this launch path (for example pnpm source mode).
    case absent
}

protocol PickyProcessRunning: AnyObject {
    var terminationHandler: ((Int32) -> Void)? { get set }
    /// PID of the running child, or `nil` when no process is alive. Used
    /// purely for diagnostics (the launcher writes it into
    /// `agentd.status.json` so a stalled handshake can be correlated with a
    /// concrete agentd process). Test doubles can rely on the default `nil`
    /// implementation below.
    var processIdentifier: Int32? { get }
    func launch(configuration: PickyAgentDaemonConfiguration, stdout: @escaping (Data) -> Void, stderr: @escaping (Data) -> Void) throws
    /// Requests termination and returns immediately. Escalation to SIGKILL
    /// happens off the caller's thread, so stopping a Pickle daemon never
    /// freezes the main thread while Node finishes its shutdown.
    func terminate()
    /// Blocks until the process has exited. Reserved for app quit and update
    /// relaunch, where the caller must not continue while Node is still alive.
    func terminateAndWaitForExit()
}

extension PickyProcessRunning {
    var processIdentifier: Int32? { nil }
    func terminateAndWaitForExit() { terminate() }
}

