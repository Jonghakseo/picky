//
//  PickyMeetingFailureCopy.swift
//  Picky
//
//  What the app says when a meeting or one of its actions failed. The Host stores the reason as an English sentence (the
//  CLI and logs print it as is), written by the Host itself (agentd/src/host/meeting-service.ts) or sent by this app when a
//  capture or transcription step fails (`PickyMeetingCoordinator.plainText`). The screens show a sentence of their own for
//  the reasons a user can act on and a plain "it failed" line for the rest, so an internal error never reaches the UI.
//

import Foundation

enum PickyMeetingFailureCopy {
    /// The sentences this app sends to the Host when a step fails; `PickyMeetingCoordinator` reports exactly these.
    nonisolated enum AppReason {
        static let screenRecordingDenied = "Screen Recording is off for Picky. Turn it on in System Settings > Privacy & Security > Screen & System Audio Recording, then record again."
        static let microphoneDenied = "Microphone access is off for Picky. Turn it on in System Settings > Privacy & Security > Microphone, then record again."
        static let speechPermissionDenied = "Speech Recognition is off for Picky. Turn it on in System Settings > Privacy & Security > Speech Recognition, then transcribe again."
        static let groqKeyMissing = "No Groq API key is saved. Add one in Picky's settings, or transcribe with Apple instead."
        static let nothingRecovered = "Nothing could be recovered from this recording."
        /// A virtual meeting in hands-free could not start: this Mac cannot hear the end of speech by itself.
        static let handsFreeNeedsNewerMacOS = "Hands-free needs macOS 26 or later. Use push to talk instead."
        /// A virtual meeting in hands-free could not start: the on-device recognizer has no model for the app's language.
        static let speechLanguageUnsupported = "Speech recognition does not support this language on this Mac."
    }

    /// The meeting failures a user can do something about, keyed by the reason the Host keeps.
    private static let meetingReasons: [String: String] = [
        "The Host stopped before the notes were written. Summarize again.": "hub.meetings.failure.hostStopped",
        "No audio was captured.": "hub.meetings.failure.noAudio",
        "The meeting has no audio to transcribe.": "hub.meetings.failure.noAudio",
        AppReason.nothingRecovered: "hub.meetings.failure.noAudio",
        "The meeting has no transcript to summarize.": "hub.meetings.failure.noTranscript",
        AppReason.screenRecordingDenied: "hub.meetings.failure.screenRecording",
        AppReason.microphoneDenied: "hub.meetings.failure.microphone",
        AppReason.speechPermissionDenied: "hub.meetings.failure.speechRecognition",
        AppReason.groqKeyMissing: "hub.meetings.failure.groqKey",
    ]

    /// The same reasons for a virtual meeting, which is talked rather than recorded or transcribed: the way on is "이어서 대화", or a
    /// new meeting when the way of talking itself cannot work on this Mac.
    private static let virtualReasons: [String: String] = [
        AppReason.microphoneDenied: "hub.meetings.virtual.failure.microphone",
        AppReason.speechPermissionDenied: "hub.meetings.virtual.failure.speechRecognition",
        AppReason.handsFreeNeedsNewerMacOS: "hub.meetings.virtual.failure.handsFree",
        AppReason.speechLanguageUnsupported: "hub.meetings.virtual.failure.language",
    ]

    /// The recorded meetings' sentences that read true for a conversation as well.
    private static let sharedWithVirtual: Set<String> = ["hub.meetings.failure.hostStopped", "hub.meetings.failure.noAudio"]

    /// The step a failed meeting stopped in, which is the one its retry button runs.
    enum Step {
        case summarize, transcribe
    }

    /// The banner of a failed meeting: the reason when the user can act on it, otherwise that the step it stopped in could not be
    /// finished (the retry button next to it names the same step). Only a meeting whose step is unknown gets the general line.
    /// A virtual meeting (`isVirtual`) never says to record or transcribe again, and its general line is about the conversation.
    static func meetingFailure(_ reason: String?, step: Step? = nil, isVirtual: Bool = false) -> PickyMeetingCopy {
        if isVirtual {
            if let key = reason.flatMap({ virtualReasons[$0] }) { return PickyMeetingCopy(key) }
            if let key = reason.flatMap({ meetingReasons[$0] }), sharedWithVirtual.contains(key) { return PickyMeetingCopy(key) }
            return step == .summarize ? PickyMeetingCopy("hub.meetings.banner.failed.summarize") : PickyMeetingCopy("hub.meetings.virtual.banner.failed")
        }
        if let key = reason.flatMap({ meetingReasons[$0] }) { return PickyMeetingCopy(key) }
        return switch step {
        case .summarize: PickyMeetingCopy("hub.meetings.banner.failed.summarize")
        case .transcribe: PickyMeetingCopy("hub.meetings.banner.failed.transcribe")
        case nil: PickyMeetingCopy("hub.meetings.banner.failed")
        }
    }

    /// The Host's reason when an action went back to `open` because its Pickle was deleted.
    static let pickleDeletedReason = "The Pickle was deleted."
    static let restartedReason = "Picky restarted before the Pickle could be created."
    /// The Host refused the hand-off's folder because it is gone (`MeetingService.handOff`); the folder follows.
    static let folderMissingPrefix = "Working folder does not exist: "

    /// What an action that went back to `open` with a reason says: a deleted Pickle, a restart, a folder that is gone, or a Pickle
    /// that could not be created. The Host's own sentence of an unknown failure is kept as `detail` for the help text, so it never
    /// stands in the line itself.
    struct ActionReason: Equatable {
        let copy: PickyMeetingCopy
        let detail: String?
    }

    static func actionReason(_ reason: String) -> ActionReason {
        if reason == pickleDeletedReason { return ActionReason(copy: PickyMeetingCopy("meeting.action.reason.pickleDeleted"), detail: nil) }
        if reason == restartedReason { return ActionReason(copy: PickyMeetingCopy("meeting.action.reason.restarted"), detail: nil) }
        if reason.hasPrefix(folderMissingPrefix) {
            let folder = String(reason.dropFirst(folderMissingPrefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
            if !folder.isEmpty {
                return ActionReason(
                    copy: PickyMeetingCopy("meeting.action.reason.folderMissing", .string(PickyHomeRelativePath.abbreviate(folder))), detail: nil)
            }
        }
        return ActionReason(copy: PickyMeetingCopy("meeting.action.reason.failed"), detail: reason)
    }
}
