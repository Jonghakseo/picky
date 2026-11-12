//
//  PickyAgentPiOAuthProtocol.swift
//  Picky
//
//  Events picky-agentd sends while the user signs in to a Pi provider: login status,
//  the browser URL to open, prompts for input, and the reload that follows.
//

import Foundation

/// One stored sign-in of a provider. `label` is the provider's name for it (an email address), `name` the one the user gave it.
nonisolated struct PickyPiOAuthAccount: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var label: String?
    var name: String?
    /// The sign-in was copied from the Pi CLI and has not been made again in Picky.
    var importedFromPi: Bool?
    var active: Bool

    /// The user's name for it, else the provider's, else nothing: the caller then numbers it.
    var givenName: String? {
        if let name, !name.isEmpty { return name }
        if let label, !label.isEmpty { return label }
        return nil
    }
}

/// Where a finished sign-in landed: a new account, or one Picky already stored.
nonisolated struct PickyPiOAuthSignInResult: Codable, Equatable, Sendable {
    enum Outcome: String, Codable, Sendable { case added, refreshed }
    let accountId: String
    let outcome: Outcome
}

nonisolated struct PickyPiOAuthStatusEvent: Decodable, Equatable {
    let requestId: String
    let providerId: PickyPiOAuthLoginProvider
    let configured: Bool
    let source: String?
    let label: String?
    /// Absent from a daemon that keeps a single sign-in per provider.
    var accounts: [PickyPiOAuthAccount]? = nil
    var signIn: PickyPiOAuthSignInResult? = nil

    var authStatus: PickyPiOAuthLoginAuthStatus {
        PickyPiOAuthLoginAuthStatus(configured: configured, source: source, label: label, accounts: accounts ?? [], signIn: signIn)
    }
}

nonisolated struct PickyPiOAuthUrlRequestEvent: Decodable, Equatable {
    let requestId: String
    let providerId: PickyPiOAuthLoginProvider
    let url: String
    let instructions: String?
    let userCode: String?
}

enum PickyPiOAuthPromptType: String, Decodable, Equatable {
    case text
    case secret
    case select
    case manualCode = "manual_code"
}

struct PickyPiOAuthPromptOption: Decodable, Equatable {
    let id: String
    let label: String
    let description: String?
}

nonisolated struct PickyPiOAuthPromptRequestEvent: Decodable, Equatable {
    let requestId: String
    let providerId: PickyPiOAuthLoginProvider
    let promptId: String
    let promptType: PickyPiOAuthPromptType
    let message: String
    let placeholder: String?
    let options: [PickyPiOAuthPromptOption]?
}

nonisolated struct PickyPiAuthenticationReloadedEvent: Decodable, Equatable {
    let requestId: String
    let reloadedHandleCount: Int
}
