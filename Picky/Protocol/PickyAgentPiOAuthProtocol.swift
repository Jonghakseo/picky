//
//  PickyAgentPiOAuthProtocol.swift
//  Picky
//
//  Events picky-agentd sends while the user signs in to a Pi provider: login status,
//  the browser URL to open, prompts for input, and the reload that follows.
//

import Foundation

nonisolated struct PickyPiOAuthStatusEvent: Decodable, Equatable {
    let requestId: String
    let providerId: PickyPiOAuthLoginProvider
    let configured: Bool
    let source: String?
    let label: String?

    var authStatus: PickyPiOAuthLoginAuthStatus {
        PickyPiOAuthLoginAuthStatus(configured: configured, source: source, label: label)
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
