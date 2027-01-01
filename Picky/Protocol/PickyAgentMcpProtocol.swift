//
//  PickyAgentMcpProtocol.swift
//  Picky
//
//  MCP server management payloads shared by the app and picky-agentd protocol.
//  Servers live in Pi's global `mcp.json`; agentd reads and edits it.
//

import Foundation

/// Which agents connect to an MCP server. Stored as `pickyScope` in the server's `mcp.json` entry.
enum PickyMcpScope: String, Codable, Equatable, CaseIterable, Identifiable {
    /// The main Picky agent and every Pickle.
    case all
    /// The main Picky agent only.
    case main

    var id: String { rawValue }
}

struct PickyMcpServer: Decodable, nonisolated Equatable, Identifiable {
    /// Connection state as Pi reports it. Unknown future states decode as `failed`.
    enum State: String, Decodable, Equatable {
        case disabled
        case connecting
        case connected
        case disconnected
        case needsAuth = "needs-auth"
        case failed
        case closed

        init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = State(rawValue: raw) ?? .failed
        }
    }

    let name: String
    var pickyScope: PickyMcpScope
    let enabled: Bool
    let exposure: String
    /// The command line of a stdio server or the URL of an HTTP server.
    let transport: String
    let state: State
    let tools: [String]
    let error: String?
    let usesOAuth: Bool
    /// The entry as JSON text, secret-looking `env`/`headers` values masked. Older daemons omit it.
    var configJson: String? = nil

    var id: String { name }
}

/// A server change the main agent proposed. Nothing is written until the user applies it.
nonisolated struct PickyMcpServerProposal: Decodable, Equatable, Identifiable {
    enum Kind: String, Decodable, Equatable {
        case add
        case update

        init(from decoder: Decoder) throws {
            self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .add
        }
    }

    struct Secret: Decodable, Equatable, Hashable {
        /// `env.NAME` or `headers.NAME`.
        let path: String
        let hint: String?
        let template: String?

        /// The variable or header name, without its section.
        var key: String { path.split(separator: ".", maxSplits: 1).last.map(String.init) ?? path }
    }

    let id: String
    let name: String
    let kind: Kind
    /// The entry as it will be written, secrets masked.
    let configJson: String
    let secrets: [Secret]
    let summary: String
    let source: String?
    /// What it replaces: the current entry, or the earlier proposal for the name. Masked.
    let previousConfigJson: String?
    let createdAt: Date
    /// Why the last apply failed.
    let error: String?
}

nonisolated struct PickyMcpServerProposalsChangedEvent: Decodable, Equatable {
    let proposals: [PickyMcpServerProposal]
}

nonisolated struct PickyMcpServerListEvent: Decodable, Equatable {
    let commandId: String
    let ok: Bool
    let configPath: String?
    let servers: [PickyMcpServer]
    let configErrors: [String]
    @PickyDaemonErrorText var errorMessage: String?
    /// Open proposals, from the primary daemon. Older daemons omit it.
    var proposals: [PickyMcpServerProposal]? = nil
}

enum PickyMcpServerOperation: String, Decodable, Equatable {
    case add
    case update
    case remove
    case signIn
    case cancelSignIn
    case signOut
    case applyProposal
    case dismissProposal
}

enum PickyMcpServerErrorCode: String, Decodable, Equatable {
    case duplicate
    case invalid
    case notFound
    /// `signIn` stopped because the user cancelled it (`cancelSignIn`).
    case cancelled
}

nonisolated struct PickyMcpServerOperationCompletedEvent: Decodable, Equatable {
    let requestId: String
    let operation: PickyMcpServerOperation
    let name: String
    let ok: Bool
    /// Raw string so a newer daemon's unknown code decodes as a generic failure.
    let errorCode: String?
    @PickyDaemonErrorText var errorMessage: String?
    /// `applyProposal`: the server's state after connecting, and its tool count.
    var state: PickyMcpServer.State? = nil
    var toolCount: Int? = nil

    var code: PickyMcpServerErrorCode? { errorCode.flatMap(PickyMcpServerErrorCode.init(rawValue:)) }
}

nonisolated extension PickyEvent {
    static func decodeMcpServerEvent(type: String, decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "mcpServerList": .mcpServerList(try PickyMcpServerListEvent(from: decoder))
        case "mcpServersChanged": .mcpServersChanged
        case "mcpServerProposalsChanged": .mcpServerProposalsChanged(try PickyMcpServerProposalsChangedEvent(from: decoder).proposals)
        case "mcpServerOperationCompleted": .mcpServerOperationCompleted(try PickyMcpServerOperationCompletedEvent(from: decoder))
        default: nil
        }
    }
}
