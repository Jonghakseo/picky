//
//  PickyRemoteHubRequestHandler.swift
//  Picky
//
//  Runs the app-owned actions the gateway asks for on behalf of a paired
//  phone. Everything else (session steer/follow-up, queue, runtime options)
//  goes straight from the gateway to the owning daemon and never reaches here.
//
//  Two rules this file exists to keep:
//    1. A remote request never changes what the Mac is showing — no card
//       selection, no panel, no cursor bubble, no spoken reply.
//    2. A remote request never opens a macOS permission prompt.
//

import Foundation

/// Error carrying a wire code the gateway can map to phone copy.
struct PickyRemoteHubError: LocalizedError, Equatable {
    let code: String
    let message: String

    var errorDescription: String? { message }

    static func unavailable(_ message: String) -> PickyRemoteHubError {
        PickyRemoteHubError(code: PickyRemoteHubErrorCode.macUnavailable, message: message)
    }
}

@MainActor
protocol PickyRemoteMainAgentActions: AnyObject {
    /// Submits to the always-on main agent with a remote-owned context: no
    /// screen capture, no cursor bubble, no TTS. `contextId` is the id a
    /// messenger channel chose so it can match the reply; nil picks a new one.
    /// `channel` is that messenger; nil means the phone.
    func submitMainFromRemote(text: String, contextId: String?, channel: String?, replyTo: PickyReplyReference?) async throws
    func abortMainFromRemote() async throws
    func answerMainQuestionFromRemote(requestID: String, value: JSONValue) async throws
    /// The app's New conversation control, for a messenger's `/new`. Throws when none was started.
    func startNewMainConversationFromRemote() async throws
}

@MainActor
protocol PickyRemoteDictationTranscribing: AnyObject {
    /// Transcribes a recording with the Mac's configured speech service and
    /// deletes the file afterwards.
    func transcribe(filePath: String, mime: String) async throws -> String
}

@MainActor
final class PickyRemoteHubRequestHandler {
    private weak var mainAgent: (any PickyRemoteMainAgentActions)?
    private weak var dictation: (any PickyRemoteDictationTranscribing)?
    private let presence: @MainActor () -> PickyRemoteMacPresence

    init(
        mainAgent: (any PickyRemoteMainAgentActions)?,
        dictation: (any PickyRemoteDictationTranscribing)?,
        presence: @escaping @MainActor () -> PickyRemoteMacPresence = { PickyRemoteMacPresence.current() }
    ) {
        self.mainAgent = mainAgent
        self.dictation = dictation
        self.presence = presence
    }

    func handle(requestId: String, request: PickyRemoteHubRequest) async -> PickyRemoteHubResponse {
        do {
            return .ok(requestId: requestId, data: try await perform(request))
        } catch let error as PickyRemoteHubError {
            return .failure(requestId: requestId, code: error.code, message: error.message)
        } catch {
            return .failure(
                requestId: requestId,
                code: PickyRemoteHubErrorCode.failed,
                message: error.localizedDescription
            )
        }
    }

    private func perform(_ request: PickyRemoteHubRequest) async throws -> JSONValue? {
        switch request {
        case .mainSend(let text, let contextId, let channel, let replyTo):
            try await requireMainAgent().submitMainFromRemote(text: text, contextId: contextId, channel: channel, replyTo: replyTo)
            return nil
        case .mainAbort:
            try await requireMainAgent().abortMainFromRemote()
            return nil
        case .mainAnswer(let requestId, let value):
            try await requireMainAgent().answerMainQuestionFromRemote(requestID: requestId, value: value)
            return nil
        case .mainNew:
            try await requireMainAgent().startNewMainConversationFromRemote()
            return nil
        case .dictationTranscribe(let filePath, let mime):
            guard let dictation else {
                throw PickyRemoteHubError(
                    code: PickyRemoteHubErrorCode.macUnavailable,
                    message: L10n.t("settings.remote.error.dictationUnavailable")
                )
            }
            let text = try await dictation.transcribe(filePath: filePath, mime: mime)
            return .object(["text": .string(text)])
        case .macPresence:
            return presence().wireValue
        }
    }

    private func requireMainAgent() throws -> any PickyRemoteMainAgentActions {
        guard let mainAgent else { throw PickyRemoteHubError.unavailable(L10n.t("settings.remote.error.appUnavailable")) }
        return mainAgent
    }
}
