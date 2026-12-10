//
//  PickyHostProtocol.swift
//  Picky
//
//  Codable models for the Host's own wire protocol (agentd/src/host/protocol.ts). The Host is the
//  process that starts the daemons; the app asks it to spawn and release Pickle children. The
//  envelope matches the daemon protocol (`id`, `protocolVersion`, `timestamp`), the command set
//  does not. Fixtures: `contracts/host/*.json`, checked by PickyHostProtocolContractTests.
//

import Foundation

enum PickyHostCommand: Equatable {
    /// Carries no launch values: the Host reads the Pi folder and binary from its own environment and the Pickle
    /// model and thinking level from the primary's core settings.
    case spawnPickleDaemon(sessionId: String, cwd: String)
    case releasePickleDaemon(sessionId: String, generation: Int)
    case releaseAllPickleDaemons
    case listPickleDaemons
    /// The three lifecycle commands below keep their shape across versions: they are what a newer app says to an older Host
    /// (docs/host-background-mode.md, "Lifecycle commands"; fixtures in `contracts/host-lifecycle/`).
    case hostStatus
    /// The Host answers `hostStopping`, then stops every daemon and exits with code 0. `runId` (from `hostStatus`) makes a Host
    /// that restarted meanwhile refuse it with `hostRunMismatch`.
    case stopHost(runId: String?)
    /// `now`: like `stopHost` but exits with 75, which launchd restarts. `idle`: the Host finishes its running work first, refusing new
    /// work, then exits 75 (docs/host-version-handover.md); a Host built before that answers `notSupported`.
    case retireHost(when: PickyHostRetireWhen, runId: String?)
}

/// When a retiring Host ends: once its work is done, or right away (exit code 75 either way).
enum PickyHostRetireWhen: String, Codable, Equatable {
    case idle
    case now
}

struct PickyHostCommandEnvelope: Codable, Equatable {
    var id: String
    var protocolVersion: String
    var command: PickyHostCommand

    init(id: String = "host-cmd-\(UUID().uuidString)", command: PickyHostCommand) {
        self.id = id
        self.protocolVersion = pickyAgentProtocolVersion
        self.command = command
    }

    private enum CodingKeys: String, CodingKey {
        case id, protocolVersion, type, sessionId, cwd, generation, when, runId
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        protocolVersion = try container.decode(String.self, forKey: .protocolVersion)
        switch try container.decode(String.self, forKey: .type) {
        case "spawnPickleDaemon":
            command = .spawnPickleDaemon(
                sessionId: try container.decode(String.self, forKey: .sessionId),
                cwd: try container.decode(String.self, forKey: .cwd)
            )
        case "releasePickleDaemon":
            command = .releasePickleDaemon(
                sessionId: try container.decode(String.self, forKey: .sessionId),
                generation: try container.decode(Int.self, forKey: .generation)
            )
        case "releaseAllPickleDaemons":
            command = .releaseAllPickleDaemons
        case "listPickleDaemons":
            command = .listPickleDaemons
        case "hostStatus":
            command = .hostStatus
        case "stopHost":
            command = .stopHost(runId: try container.decodeIfPresent(String.self, forKey: .runId))
        case "retireHost":
            command = .retireHost(
                when: try container.decode(PickyHostRetireWhen.self, forKey: .when),
                runId: try container.decodeIfPresent(String.self, forKey: .runId)
            )
        case let other:
            throw DecodingError.dataCorruptedError(forKey: .type, in: container, debugDescription: "Unknown Host command \(other)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(protocolVersion, forKey: .protocolVersion)
        switch command {
        case .spawnPickleDaemon(let sessionId, let cwd):
            try container.encode("spawnPickleDaemon", forKey: .type)
            try container.encode(sessionId, forKey: .sessionId)
            try container.encode(cwd, forKey: .cwd)
        case .releasePickleDaemon(let sessionId, let generation):
            try container.encode("releasePickleDaemon", forKey: .type)
            try container.encode(sessionId, forKey: .sessionId)
            try container.encode(generation, forKey: .generation)
        case .releaseAllPickleDaemons:
            try container.encode("releaseAllPickleDaemons", forKey: .type)
        case .listPickleDaemons:
            try container.encode("listPickleDaemons", forKey: .type)
        case .hostStatus:
            try container.encode("hostStatus", forKey: .type)
        case .stopHost(let runId):
            try container.encode("stopHost", forKey: .type)
            try container.encodeIfPresent(runId, forKey: .runId)
        case .retireHost(let when, let runId):
            try container.encode("retireHost", forKey: .type)
            try container.encode(when, forKey: .when)
            try container.encodeIfPresent(runId, forKey: .runId)
        }
    }
}

enum PickyHostErrorCode: nonisolated Equatable {
    case invalidCommand
    case hostShuttingDown
    /// The Host retires for a newer build and starts nothing new.
    case hostRetiring
    case pickleDaemonAlreadyRunning
    case pickleDaemonNotRunning
    case pickleDaemonGenerationMismatch
    case pickleDaemonSpawnTimeout
    case pickleDaemonSpawnFailed
    /// A code this app does not know yet. The error still reaches the command it answers.
    case unknown(String)

    init(rawValue: String) {
        switch rawValue {
        case "invalidCommand": self = .invalidCommand
        case "hostShuttingDown": self = .hostShuttingDown
        case "hostRetiring": self = .hostRetiring
        case "pickleDaemonAlreadyRunning": self = .pickleDaemonAlreadyRunning
        case "pickleDaemonNotRunning": self = .pickleDaemonNotRunning
        case "pickleDaemonGenerationMismatch": self = .pickleDaemonGenerationMismatch
        case "pickleDaemonSpawnTimeout": self = .pickleDaemonSpawnTimeout
        case "pickleDaemonSpawnFailed": self = .pickleDaemonSpawnFailed
        default: self = .unknown(rawValue)
        }
    }
}

struct PickyHostSpawnedEvent: Decodable, Equatable {
    var commandId: String
    var sessionId: String
    var generation: Int
    var port: Int
}

struct PickyHostReleasedEvent: Decodable, Equatable {
    var commandId: String
    var sessionId: String
    var generation: Int
}

struct PickyHostReleasedDaemon: Decodable, Equatable {
    var sessionId: String
    var generation: Int
}

struct PickyHostAllReleasedEvent: Decodable, Equatable {
    var commandId: String
    var released: [PickyHostReleasedDaemon]
}

struct PickyHostDaemonListEntry: Decodable, Equatable {
    var sessionId: String
    var generation: Int
    var port: Int
    /// True for a daemon found still running after a Host restart.
    var adopted: Bool
}

struct PickyHostPrimaryInfo: Decodable, Equatable {
    var pid: Int
    var port: Int
}

struct PickyHostDaemonListEvent: Decodable, Equatable {
    var commandId: String
    var primary: PickyHostPrimaryInfo?
    var children: [PickyHostDaemonListEntry]
}

/// How the Host was started: by the app, ending with it, or on its own (docs/host-background-mode.md).
enum PickyHostLifetime: Equatable {
    case app
    case background
    case unknown(String)

    init(rawValue: String) {
        switch rawValue {
        case "app": self = .app
        case "background": self = .background
        default: self = .unknown(rawValue)
        }
    }
}

/// The work a Host still has running, as `hostStatus` counts it.
struct PickyHostWork: Decodable, Equatable {
    var runningPickles: Int
    var mainTurnRunning: Bool
    var runningTasks: Int

    static let none = PickyHostWork(runningPickles: 0, mainTurnRunning: false, runningTasks: 0)

    /// The number the app shows while a retiring Host finishes.
    var remaining: Int { runningPickles + (mainTurnRunning ? 1 : 0) + runningTasks }
}

/// The answer to `hostStatus` (`hostStatusReport` on the wire). Its shape is fixed across versions, like the command.
struct PickyHostStatusEvent: Decodable, Equatable {
    var commandId: String
    /// Compared as an exact string with the app's own build id.
    var buildId: String
    var lifetime: PickyHostLifetime
    var pid: Int
    var runId: String
    var retiring: Bool
    var work: PickyHostWork
    /// The Host is still deciding which recorded daemons it adopts, so `work` may miss their Pickles: ask again before judging it idle.
    /// Absent from a Host older than the field.
    var adopting: Bool

    private enum CodingKeys: String, CodingKey { case commandId, buildId, lifetime, pid, runId, retiring, work, adopting }

    init(
        commandId: String, buildId: String, lifetime: PickyHostLifetime, pid: Int, runId: String, retiring: Bool = false,
        work: PickyHostWork = .none, adopting: Bool = false
    ) {
        self.commandId = commandId
        self.buildId = buildId
        self.lifetime = lifetime
        self.pid = pid
        self.runId = runId
        self.retiring = retiring
        self.work = work
        self.adopting = adopting
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        commandId = try container.decode(String.self, forKey: .commandId)
        buildId = try container.decode(String.self, forKey: .buildId)
        lifetime = PickyHostLifetime(rawValue: try container.decode(String.self, forKey: .lifetime))
        pid = try container.decode(Int.self, forKey: .pid)
        runId = try container.decode(String.self, forKey: .runId)
        retiring = try container.decodeIfPresent(Bool.self, forKey: .retiring) ?? false
        work = try container.decodeIfPresent(PickyHostWork.self, forKey: .work) ?? .none
        adopting = try container.decodeIfPresent(Bool.self, forKey: .adopting) ?? false
    }
}

/// Broadcast to every client for each child exit, requested or not.
struct PickyHostDaemonExitedEvent: Decodable, Equatable {
    var sessionId: String
    var generation: Int
    var exitCode: Int?
    var signal: String?
    var requested: Bool
}

struct PickyHostErrorEvent: Decodable, Equatable {
    var code: PickyHostErrorCode
    var message: String
    var commandId: String?
    /// `pickleDaemonSpawnFailed` for a child that exited before it was ready: its exit code.
    var exitCode: Int?
    /// `pickleDaemonSpawnTimeout`: how long the Host waited for the child, in seconds.
    var timeoutSeconds: Double?

    private enum CodingKeys: String, CodingKey { case code, message, commandId, exitCode, timeoutSeconds }

    init(code: PickyHostErrorCode, message: String, commandId: String?, exitCode: Int? = nil, timeoutSeconds: Double? = nil) {
        self.code = code
        self.message = message
        self.commandId = commandId
        self.exitCode = exitCode
        self.timeoutSeconds = timeoutSeconds
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        code = PickyHostErrorCode(rawValue: try container.decode(String.self, forKey: .code))
        message = try container.decode(String.self, forKey: .message)
        commandId = try container.decodeIfPresent(String.self, forKey: .commandId)
        exitCode = try container.decodeIfPresent(Int.self, forKey: .exitCode)
        timeoutSeconds = try container.decodeIfPresent(Double.self, forKey: .timeoutSeconds)
    }
}

enum PickyHostEvent: Equatable {
    case hello(serverName: String, supportedProtocolVersions: [String])
    case pickleDaemonSpawned(PickyHostSpawnedEvent)
    case pickleDaemonReleased(PickyHostReleasedEvent)
    case allPickleDaemonsReleased(PickyHostAllReleasedEvent)
    case pickleDaemonList(PickyHostDaemonListEvent)
    case pickleDaemonExited(PickyHostDaemonExitedEvent)
    case hostStatus(PickyHostStatusEvent)
    /// The answer to `stopHost`: the Host stops its daemons next, and the connection closes when it exits.
    case hostStopping(commandId: String)
    /// The answer to `retireHost`.
    case hostRetiring(commandId: String, when: PickyHostRetireWhen)
    case error(PickyHostErrorEvent)
    /// An event type added after this app was built. Ignored by the client.
    case unknown(type: String)

    /// The command this event answers, if it answers one.
    var commandId: String? {
        switch self {
        case .pickleDaemonSpawned(let event): event.commandId
        case .pickleDaemonReleased(let event): event.commandId
        case .allPickleDaemonsReleased(let event): event.commandId
        case .pickleDaemonList(let event): event.commandId
        case .hostStatus(let event): event.commandId
        case .hostStopping(let commandId), .hostRetiring(let commandId, _): commandId
        case .error(let event): event.commandId
        case .hello, .pickleDaemonExited, .unknown: nil
        }
    }
}

struct PickyHostEventEnvelope: Decodable, Equatable {
    var id: String
    var protocolVersion: String
    var timestamp: Date
    var event: PickyHostEvent
    /// The command this frame answers, read from any frame type, so an answer of a type this app does not know yet (what a
    /// newer Host sends to `stopHost`, for example) still completes its command.
    var commandId: String?

    private enum CodingKeys: String, CodingKey {
        case id, protocolVersion, timestamp, type, serverName, supportedProtocolVersions, commandId, when
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        protocolVersion = try container.decode(String.self, forKey: .protocolVersion)
        timestamp = try container.decode(Date.self, forKey: .timestamp)
        let type = try container.decode(String.self, forKey: .type)
        commandId = try? container.decodeIfPresent(String.self, forKey: .commandId)
        switch type {
        case "hello":
            event = .hello(
                serverName: try container.decode(String.self, forKey: .serverName),
                supportedProtocolVersions: try container.decode([String].self, forKey: .supportedProtocolVersions)
            )
        case "pickleDaemonSpawned": event = .pickleDaemonSpawned(try PickyHostSpawnedEvent(from: decoder))
        case "pickleDaemonReleased": event = .pickleDaemonReleased(try PickyHostReleasedEvent(from: decoder))
        case "allPickleDaemonsReleased": event = .allPickleDaemonsReleased(try PickyHostAllReleasedEvent(from: decoder))
        case "pickleDaemonList": event = .pickleDaemonList(try PickyHostDaemonListEvent(from: decoder))
        case "pickleDaemonExited": event = .pickleDaemonExited(try PickyHostDaemonExitedEvent(from: decoder))
        case "hostStatusReport": event = .hostStatus(try PickyHostStatusEvent(from: decoder))
        case "hostStopping": event = .hostStopping(commandId: try container.decode(String.self, forKey: .commandId))
        case "hostRetiring":
            event = .hostRetiring(
                commandId: try container.decode(String.self, forKey: .commandId),
                when: try container.decode(PickyHostRetireWhen.self, forKey: .when)
            )
        case "error": event = .error(try PickyHostErrorEvent(from: decoder))
        default: event = .unknown(type: type)
        }
    }
}
