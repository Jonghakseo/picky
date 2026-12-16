//
//  PickyLatencyTrace.swift
//  Picky
//
//  The app-side stages `picky-debug latency` needs beyond the interaction
//  trace: the moment a main-agent submission leaves the app, and how far each
//  spoken reply's audio got (synthesis finished, first sound). Like the rest of
//  the trace these carry ids, labels, and the provider name, never text.
//

import Foundation

@MainActor
enum PickyLatencyTrace {
    static func install(
        recorder: PickyDebugTraceRecorder,
        companion: CompanionManager,
        channel: PickyDebugRouterChannel
    ) {
        channel.onSubmitSent = { [weak recorder] contextID in
            recorder?.recordAppEvent(name: "agent.submit.sent", contextID: contextID)
        }
        companion.onSpeechPlaybackMilestone = { [weak recorder, weak companion] milestone in
            guard let recorder, let companion else { return }
            let speaking = speakingReply(companion.interactionCoordinator.projection.state.output)
            recorder.recordAppEvent(
                name: "speech.\(milestone.kind.rawValue)",
                contextID: speaking?.contextID,
                outcome: milestone.provider,
                target: speaking?.speechID.uuidString
            )
        }
    }

    /// A provider reports only for the utterance its latest `speak` started,
    /// which is the one the interaction state is speaking.
    static func speakingReply(_ output: PickyOutputPhase) -> (contextID: String?, speechID: UUID)? {
        guard case .speaking(let contextID, let speechID, _, _, _, _) = output else { return nil }
        return (contextID, speechID)
    }
}
