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

/// The envelope's `kind`: `clearQueue` names a `PickyQueueClearKind`, `githubAction` a `PickyGithubActionKind`. The wire has one
/// field for both, so this holds both vocabularies (the spellings are the commands' own).
enum PickyCommandKind: String, Codable, Equatable {
    case steering, followUp, all
    case merge, enableAutoMerge, disableAutoMerge, updateBranch, addReviewer

    init(_ kind: PickyQueueClearKind) {
        switch kind {
        case .steering: self = .steering
        case .followUp: self = .followUp
        case .all: self = .all
        }
    }

    init(_ kind: PickyGithubActionKind) {
        switch kind {
        case .merge: self = .merge
        case .enableAutoMerge: self = .enableAutoMerge
        case .disableAutoMerge: self = .disableAutoMerge
        case .updateBranch: self = .updateBranch
        case .addReviewer: self = .addReviewer
        }
    }
}

/// The envelope's `mode`: `setGlobalModelScope` names a `PickyRuntimeModelScopeMode`, `githubSetAutoManage` a `PickyGithubResponseMode`.
enum PickyCommandMode: String, Codable, Equatable {
    case all, exact
    case ask, act

    init(_ mode: PickyRuntimeModelScopeMode) {
        switch mode {
        case .all: self = .all
        case .exact: self = .exact
        }
    }

    init(_ mode: PickyGithubResponseMode) {
        switch mode {
        case .ask: self = .ask
        case .act: self = .act
        }
    }
}

/// What a Pickle stop ends. `.all` also stops background async tasks (the default abort).
enum PickyAbortScope: String, Codable, Equatable {
    case response, all
}

enum PickyModelCycleDirection: String, Codable, Equatable {
    case forward, backward
}
