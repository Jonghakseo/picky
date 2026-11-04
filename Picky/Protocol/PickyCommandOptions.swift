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

/// The envelope's `kind`: `clearQueue` names a `PickyQueueClearKind`, `githubAction` a `PickyGithubActionKind`, the meeting action
/// commands a `PickyMeetingActionKind`. The wire has one field for all, so this holds every vocabulary (the spellings are the
/// commands' own).
enum PickyCommandKind: String, Codable, Equatable {
    case steering, followUp, all
    case merge, enableAutoMerge, disableAutoMerge, updateBranch, addReviewer
    case draft, pickle, mine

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

/// The envelope's `mode`: `setGlobalModelScope` names a `PickyRuntimeModelScopeMode`, `handOffMeetingActions` a
/// `PickyMeetingHandOffMode`. (`githubSetAutoManage` took a response mode
/// here before the response styles; it names a style in `styleId` now, and the Host still reads the old `mode` from older clients.)
enum PickyCommandMode: String, Codable, Equatable {
    case all, exact
    case each, group

    init(_ mode: PickyRuntimeModelScopeMode) {
        switch mode {
        case .all: self = .all
        case .exact: self = .exact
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
