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

/// The per-spawn values a Pickle child needs that the Host cannot know on its own: they are read
/// from fresh settings for every spawn, so a settings change reaches the next child without
/// restarting the Host.
struct PickyChildDaemonLaunch: Codable, Equatable {
    var piCodingAgentDir: String
    var piBinaryPath: String?
    var archivedPickleAutoDelete: Bool
    var pickleModel: String?
    var pickleThinkingLevel: String?
}

enum PickyHostCommand: Equatable {
    case spawnPickleDaemon(sessionId: String, cwd: String, launch: PickyChildDaemonLaunch)
    case releasePickleDaemon(sessionId: String, generation: Int)
    case releaseAllPickleDaemons
    case listPickleDaemons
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
        case id, protocolVersion, type, sessionId, cwd, launch, generation
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        protocolVersion = try container.decode(String.self, forKey: .protocolVersion)
        switch try container.decode(String.self, forKey: .type) {
        case "spawnPickleDaemon":
            command = .spawnPickleDaemon(
                sessionId: try container.decode(String.self, forKey: .sessionId),
                cwd: try container.decode(String.self, forKey: .cwd),
                launch: try container.decode(PickyChildDaemonLaunch.self, forKey: .launch)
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
        case let other:
            throw DecodingError.dataCorruptedError(forKey: .type, in: container, debugDescription: "Unknown Host command \(other)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(protocolVersion, forKey: .protocolVersion)
        switch command {
        case .spawnPickleDaemon(let sessionId, let cwd, let launch):
            try container.encode("spawnPickleDaemon", forKey: .type)
            try container.encode(sessionId, forKey: .sessionId)
            try container.encode(cwd, forKey: .cwd)
            try container.encode(launch, forKey: .launch)
        case .releasePickleDaemon(let sessionId, let generation):
            try container.encode("releasePickleDaemon", forKey: .type)
            try container.encode(sessionId, forKey: .sessionId)
            try container.encode(generation, forKey: .generation)
        case .releaseAllPickleDaemons:
            try container.encode("releaseAllPickleDaemons", forKey: .type)
        case .listPickleDaemons:
            try container.encode("listPickleDaemons", forKey: .type)
        }
    }
}

enum PickyHostErrorCode: Equatable {
    case invalidCommand
    case hostShuttingDown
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

    private enum CodingKeys: String, CodingKey {
        case id, protocolVersion, timestamp, type, serverName, supportedProtocolVersions
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        protocolVersion = try container.decode(String.self, forKey: .protocolVersion)
        timestamp = try container.decode(Date.self, forKey: .timestamp)
        let type = try container.decode(String.self, forKey: .type)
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
        case "error": event = .error(try PickyHostErrorEvent(from: decoder))
        default: event = .unknown(type: type)
        }
    }
}
