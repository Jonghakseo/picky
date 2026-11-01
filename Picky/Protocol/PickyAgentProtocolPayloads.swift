//
//  PickyAgentProtocolPayloads.swift
//  Picky
//
//  Decoder-only shims for daemon events whose JSON wraps the value the app
//  actually models. They have no behavior and no callers outside
//  `PickyEvent`'s decoding, so they live here instead of growing the protocol
//  model file.
//

import Foundation

nonisolated struct PickyMainMessagesSnapshotPayload: Decodable { let messages: [PickyMainAgentMessage] }
nonisolated struct PickyMainMessageAppendedPayload: Decodable { let message: PickyMainAgentMessage }
nonisolated struct PickyMainActivityUpdatedPayload: Decodable { let activity: PickyMainActivity? }
nonisolated struct PickyMainExtensionUiRequestedPayload: Decodable { let request: PickyExtensionUiRequest }
nonisolated struct PickyMainExtensionUiCancelledPayload: Decodable { let requestId: String }
nonisolated struct PickyMainAgentSessionInfoUpdatedPayload: Decodable { let sessionFilePath: String?; let cwd: String? }
nonisolated struct PickyMainAgentModelsSnapshotPayload: Decodable { let models: [PickyMainAgentModelOption] }
nonisolated struct PickySessionRuntimeOptionsSnapshotPayload: Decodable {
    let sessionId: String
    let requestId: String
    let models: [PickySessionRuntimeModelOption]
    let allModels: [PickySessionRuntimeModelOption]?
    let globalScope: PickyRuntimeModelScope?
    let projectScope: PickyRuntimeModelScope?
    let effectiveScope: PickyRuntimeModelScope?
    let thinkingLevels: [PickyMainAgentThinkingLevel]
    let currentModel: PickySessionRuntimeModelIdentity?
}
nonisolated struct PickyMainTurnSettledPayload: Decodable { let contextId: String; let isFinal: Bool? }
nonisolated struct PickySessionResourcesReloadedPayload: Decodable { let sessionId: String }
nonisolated struct PickyExtensionUiRequestPayload: Decodable { let request: PickyExtensionUiRequest }
nonisolated struct PickyPointerOverlayRequestedPayload: Decodable { let request: PickyPointerOverlayRequest }
nonisolated struct PickyAnnotationOverlayRequestedPayload: Decodable { let request: PickyAnnotationOverlayRequest }
nonisolated struct PickySlashCommandsSnapshotPayload: Decodable { let sessionId: String; let requestId: String?; let commands: [PickySlashCommand] }
nonisolated struct PickyRewindTargetsSnapshotPayload: Decodable { let sessionId: String; let requestId: String?; let targets: [PickyRewindTarget] }
nonisolated struct PickySessionRewoundPayload: Decodable { let sessionId: String; let editorText: String?; let removedIds: [String]; let removedMessageCount: Int?; let undoAvailable: Bool? }
nonisolated struct PickySessionRewindUndonePayload: Decodable { let sessionId: String; let restoredIds: [String] }
nonisolated struct PickySessionProjectionRemovedPayload: Decodable { let sessionId: String }

nonisolated struct PickyErrorEvent: Decodable, Equatable {
    let code: String
    let message: String
    let commandId: String?
}

/// Positive per-command acknowledgement unicast by agentd after a command
/// handler resolves. Races against `error` in `sendAwaitingError` so callers
/// settle as soon as the daemon confirms instead of waiting out the timeout.
nonisolated struct PickyAckEvent: Decodable, Equatable {
    let commandId: String
}

/// How many daemons a Host delivered `commandId` to, and so how many replies to expect.
nonisolated struct PickyCommandFanoutEvent: Decodable, Equatable {
    let commandId: String
    let daemonCount: Int
}
