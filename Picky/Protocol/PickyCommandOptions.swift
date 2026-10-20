//
//  PickyCommandOptions.swift
//  Picky
//
//  Small value types carried as arguments of `PickyCommandEnvelope`. They keep
//  the wire spelling of agentd's command schemas in agentd/src/protocol.ts.
//

import Foundation

enum PickyQueueClearKind: String, Codable, Equatable {
    case steering, followUp, all
}

/// What a Pickle stop ends. `.all` also stops background async tasks (the default abort).
enum PickyAbortScope: String, Codable, Equatable {
    case response, all
}

enum PickyModelCycleDirection: String, Codable, Equatable {
    case forward, backward
}
