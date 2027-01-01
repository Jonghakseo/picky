//
//  PickyAgentConnectorProtocol.swift
//  Picky
//
//  Service connection payloads (Notion, Google Workspace, Gmail) shared by the app and
//  picky-agentd. Contract: `agentd/src/features/connectors/schema.ts`,
//  `docs/connectors.md`, fixtures in `contracts/protocol/*connector*`.
//  `getConnectorAccess` / `connectorAccess` are for Google tools running in a
//  daemon and are not mirrored here (external-only).
//

import Foundation

enum PickyConnectorID: String, Codable, Equatable, CaseIterable, Identifiable {
    case notion
    /// Google Workspace through Picky's verified client: Calendar, Docs and Sheets, Drive.
    case google
    /// Gmail through an OAuth client the user created in their own Google Cloud project. Gmail's scopes are
    /// restricted, so Picky's shared client does not ask for them (docs/connectors.md "Gmail").
    case gmail

    var id: String { rawValue }
}

/// The Google service groups behind the Google tools. `docs` covers Docs and Sheets. `gmail` is the Gmail
/// connector's; the Google Workspace dialog offers only `workspace`.
enum PickyGoogleService: String, Codable, Equatable, CaseIterable, Identifiable {
    case calendar
    case docs
    case drive
    case gmail

    var id: String { rawValue }

    /// What the daemon requests when the app sends no list.
    static let defaultSelection: [PickyGoogleService] = [.calendar, .docs, .drive]
    /// What Google Workspace's card can connect. Gmail has its own card.
    static let workspace: [PickyGoogleService] = [.calendar, .docs, .drive]
}

enum PickyConnectorState: String, Codable, Equatable {
    case disconnected
    case connecting
    case connected
    case needsReauth
    case partial
    case unavailable

    /// An unknown future state decodes as `unavailable`, which offers no action.
    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PickyConnectorState(rawValue: raw) ?? .unavailable
    }
}

enum PickyConnectorUnavailableReason: String, Equatable {
    case clientNotConfigured
    case secretStoreUnavailable
}

/// Encodable only for the Hub's display cache (`PickyHubConnectorStatusCache`); the app never sends it.
struct PickyConnectorStatus: Codable, nonisolated Equatable, Identifiable {
    let id: PickyConnectorID
    let state: PickyConnectorState
    /// The signed-in account's email. Google only.
    var account: String?
    /// Google: the services whose every scope the user allowed. Raw strings so a newer daemon's service decodes.
    var grantedServices: [String]?
    /// Google: the services the user asked for in the last connect.
    var requestedServices: [String]?
    /// Gmail: whether Picky asks before each Gmail search, read, or draft. Nil when the daemon did not say; the card then shows it as on, the safer reading.
    var confirmGmail: Bool?
    /// Gmail: whether the user's own OAuth client is saved. Without it the card offers the setup.
    var clientConfigured: Bool?
    /// Gmail: the Google Cloud project of the saved client.
    var clientProjectId: String?
    /// Notion: how many tools the MCP server offers while connected.
    var toolCount: Int?
    /// Raw string; use `reason`.
    var unavailableReason: String?
    var error: String?
    /// Raw string; use the properties below. Why a `needsReauth` sign-in has to be redone, when it was not plain expiry.
    var needsReauthReason: String?
    /// Google (Workspace): the live sign-in still allows Gmail from before Gmail got its own connection. Connecting again revokes it.
    var legacyGmailGrant: Bool?

    /// The user changed the Google items and Picky ended the old sign-in first, so the card says so instead of "expired".
    var needsReauthChangedServices: Bool { needsReauthReason == "servicesChanged" }
    /// Gmail: Google no longer knows the user's own client (deleted, or its project shut down). Only a new setup helps.
    var needsReauthClientRejected: Bool { needsReauthReason == "clientRejected" }
    /// Gmail: it was allowed through Google Workspace's sign-in before Gmail got its own card, and needs the new setup once.
    var needsReauthConnectionMoved: Bool { needsReauthReason == "connectionMoved" }
    var reason: PickyConnectorUnavailableReason? { unavailableReason.flatMap(PickyConnectorUnavailableReason.init(rawValue:)) }
    var granted: [PickyGoogleService] { (grantedServices ?? []).compactMap(PickyGoogleService.init(rawValue:)) }
    var requested: [PickyGoogleService] { (requestedServices ?? []).compactMap(PickyGoogleService.init(rawValue:)) }
}

/// Decodes the elements it understands and drops a connector this app does not know yet.
private struct PickyLossyConnectorStatus: Decodable {
    let status: PickyConnectorStatus?

    init(from decoder: Decoder) throws {
        status = try? PickyConnectorStatus(from: decoder)
    }
}

nonisolated struct PickyConnectorListEvent: Decodable, Equatable {
    let commandId: String
    let ok: Bool
    let connectors: [PickyConnectorStatus]
    @PickyDaemonErrorText var errorMessage: String?

    private enum CodingKeys: String, CodingKey { case commandId, ok, connectors, errorMessage }

    init(commandId: String, ok: Bool, connectors: [PickyConnectorStatus], errorMessage: String?) {
        self.commandId = commandId
        self.ok = ok
        self.connectors = connectors
        self.errorMessage = errorMessage
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        commandId = try container.decode(String.self, forKey: .commandId)
        ok = try container.decode(Bool.self, forKey: .ok)
        connectors = try container.decode([PickyLossyConnectorStatus].self, forKey: .connectors).compactMap(\.status)
        errorMessage = try container.decodeIfPresent(String.self, forKey: .errorMessage).map(PickyErrorText.display)
    }
}

/// Google sign-in: the app opens `url` in the browser. Notion's sign-in opens the browser from the daemon.
nonisolated struct PickyConnectorAuthUrlRequestedEvent: Decodable, Equatable {
    let requestId: String
    let connectorId: PickyConnectorID
    let url: String
}

enum PickyConnectorOperation: String, Decodable, Equatable {
    case connect
    case disconnect
    /// `setGmailClient`: the user's own Gmail OAuth client was saved, or refused.
    case setClient
}

enum PickyConnectorErrorCode: String, Decodable, Equatable {
    case cancelled
    case timeout
    case denied
    case clientNotConfigured
    case secretStoreUnavailable
    case alreadyConnecting
    /// `setGmailClient`: the file is not a Google OAuth client file.
    case invalidClientFile
    /// `setGmailClient`: a client of another type (a web application), where a desktop app client is needed.
    case wrongClientType
    case failed
}

nonisolated struct PickyConnectorOperationCompletedEvent: Decodable, Equatable {
    let requestId: String
    let operation: PickyConnectorOperation
    let connectorId: PickyConnectorID
    let ok: Bool
    /// Raw string so a newer daemon's unknown code decodes as a generic failure.
    let errorCode: String?
    @PickyDaemonErrorText var errorMessage: String?
    /// The connector's status after the operation, when the daemon could read it.
    let connector: PickyConnectorStatus?

    var code: PickyConnectorErrorCode? { errorCode.flatMap(PickyConnectorErrorCode.init(rawValue:)) }
}

nonisolated struct PickyConnectorsChangedEvent: Decodable, Equatable {
    let connectorId: PickyConnectorID?

    private enum CodingKeys: String, CodingKey { case connectorId }

    init(connectorId: PickyConnectorID?) {
        self.connectorId = connectorId
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        // An unknown connector still means "list again".
        connectorId = (try? container.decodeIfPresent(PickyConnectorID.self, forKey: .connectorId)) ?? nil
    }
}

nonisolated extension PickyEvent {
    static func decodeConnectorEvent(type: String, decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "connectorList": .connectorList(try PickyConnectorListEvent(from: decoder))
        case "connectorAuthUrlRequested": .connectorAuthUrlRequested(try PickyConnectorAuthUrlRequestedEvent(from: decoder))
        case "connectorOperationCompleted": .connectorOperationCompleted(try PickyConnectorOperationCompletedEvent(from: decoder))
        case "connectorsChanged": .connectorsChanged(connectorId: try PickyConnectorsChangedEvent(from: decoder).connectorId)
        default: nil
        }
    }
}
