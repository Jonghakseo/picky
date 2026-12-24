// The talk machine, and the rules of the speech services that depend on text: what is sent, what is told, what is thrown away.
import Foundation
@testable import Picky

@MainActor private func sentence(_ x: PickyTalkMachine.Sentence) -> C { .object(["turn": n(x.turn), "index": n(x.index), "text": t(x.text)]) }

@MainActor private func written(_ effect: PickyTalkMachine.Effect) -> C {
    switch effect {
    case .speak(let x): .object(["type": t("speak"), "sentence": sentence(x)])
    case .showSpoken(let x): .object(["type": t("showSpoken"), "sentence": sentence(x)])
    case .prefetch(let x): .object(["type": t("prefetch"), "text": t(x)])
    case .stopSpeaking: .object(["type": t("stopSpeaking")])
    case .clearFailure: .object(["type": t("clearFailure")])
    case .failed(.replyFailed(let reason)): .object(["type": t("replyFailed"), "reason": t(reason)])
    case .failed: .object(["type": t("voiceFailed")])
    case .cancelReply(let x): .object(["type": t("cancelReply"), "generation": n(x.generation), "turn": n(x.turn)])
    case .spoken(let x): .object(["type": t("spoken"), "generation": n(x.generation), "turn": n(x.turn), "text": t(x.text), "startMs": n(x.startMs), "endMs": n(x.endMs), "interrupted": b(x.interrupted)])
    case .utterance(let x): .object(["type": t("utterance"), "generation": n(x.generation), "turn": n(x.turn), "text": t(x.text), "startMs": n(x.startMs), "endMs": n(x.endMs), "typed": b(x.typed)])
    }
}

@MainActor func playTalk(_ steps: [[String: Any]]) -> [String] {
    var machine = PickyTalkMachine()
    return steps.map { step in
        let input = step["input"] as! [String: Any]
        func int(_ key: String) -> Int { input[key] as! Int }
        let event: PickyTalkMachine.Event = switch input["type"] as! String {
        case "start": .start(generation: int("generation"), turn: int("turn"), replyPending: input["replyPending"] as! Bool)
        case "pauseRequested": .pauseRequested
        case "resumeRequested": .resumeRequested(turn: int("turn"), replyPending: input["replyPending"] as! Bool)
        case "stopRequested": .stopRequested
        case "reply":
            { (x: [String: Any]) in .reply(.init(generation: x["generation"] as! Int, turn: x["turn"] as! Int, index: x["index"] as! Int, kind: .init(rawValue: x["kind"] as! String)!, text: x["text"] as? String)) }(input["chunk"] as! [String: Any])
        case "sentenceStarted": .sentenceStarted
        case "sentenceEnded": .sentenceEnded(played: input["played"] as! Bool)
        case "sentenceCut": .sentenceCut
        case "userBegan": .userBegan
        default: .userEnded((input["heard"] as? [String: Any]).map { .init(text: $0["text"] as! String, startMs: $0["startMs"] as! Int, endMs: $0["endMs"] as! Int, typed: $0["typed"] as! Bool) })
        }
        let effects = machine.handle(event, at: step["at"] as! Int)
        return C.object([
            "effects": .list(effects.map(written)), "phase": t("\(machine.phase)"), "generation": n(machine.generation), "turn": n(machine.turn), "queue": .list(machine.queue.map(sentence)),
            "replyEnded": b(machine.replyEnded), "failedTurn": machine.failedTurn.map { n($0) }, "holding": b(machine.holding), "headStartedAt": machine.headStartedAtMs.map { n($0) }, "headRequested": b(machine.headRequested),
        ]).written
    }
}

@MainActor private func limit(_ x: [String: Any]) -> C {
    let service = OpenAICompatibleProviderIdentity.forOpenAIBaseURL(URL(string: x["base"] as! String)!)
    let response = HTTPURLResponse(url: URL(string: "https://x.test")!, statusCode: 429, httpVersion: nil, headerFields: x["headers"] as? [String: String])!
    let limit = OpenAICompatibleRateLimit.parse(response: response, body: x["body"] as! String, provider: service, now: Date(timeIntervalSince1970: 1_800_000_000))
    let message = OpenAIAudioProviderError.rateLimited(provider: service.displayName, limit: limit).errorDescription
    return .object(["log": t(service.logName), "name": t(service.displayName), "kind": t(limit.kind.rawValue), "retryAfter": limit.retryAfter.map { n($0) }, "headers": t(limit.headerSummary), "message": t(message)])
}

@MainActor private func azure(_ text: String) -> C {
    func one(_ x: AzureOpenAIAudioConfiguration, _ path: String) -> C {
        .object(["url": t(x.deploymentURL(forAudioPath: path)?.absoluteString), "missing": t(x.missingConfigurationExplanation)])
    }
    return .object([
        "transcriptions": one(.fromTranscriptionEndpointURL(text, apiKey: "k"), "audio/transcriptions"),
        "speech": one(.fromSpeechEndpointURL(text, apiKey: nil, defaultAPIVersion: "2025-04-01-preview"), "audio/speech"),
    ])
}

@MainActor func playServices(_ input: [String: Any]) -> [String] {
    let kinds: [(String, (Any) -> C)] = [
        ("transcripts", { b(BuddyTranscriptionSilenceGuard.isSilenceHallucination($0 as! String)) }),
        ("recordings", { value in
            let x = value as! [String: Any]
            let pcm = (x["samples"] as! [Int]).reduce(into: Data()) { data, sample in withUnsafeBytes(of: Int16(sample).littleEndian) { data.append(contentsOf: $0) } }
            return b(BuddyTranscriptionSilenceGuard.containsSpeechLevelAudio(pcm, sampleRate: x["sampleRate"] as! Int))
        }),
        ("vocabularies", { value in
            let x = value as! [String: Any]
            let vocabulary = PickyTranscriptionVocabulary(termsText: x["text"] as! String, includesContextTerms: x["includes"] as! Bool)
            return .list(vocabulary.keyterms(for: BuddyTranscriptionHints(mainAgentDisplayName: x["name"] as! String, contextTerms: x["context"] as! [String])).map(C.text))
        }),
        ("limits", { limit($0 as! [String: Any]) }),
        ("failures", { value in
            let x = value as! [String: Any]
            return t(OpenAIAudioProviderError.httpError(statusCode: x["status"] as! Int, body: x["body"] as! String).errorDescription ?? "nil")
        }),
        ("bases", { value in t(OpenAIAudioConfiguration.parseBaseURLOverride(value as? String).map { OpenAIAudioConfiguration(apiKey: "k", baseURL: $0).audioURL(forPath: "audio/speech").absoluteString } ?? "nil") }),
        ("azures", { azure($0 as! String) }),
        ("elevenLabs", { value in
            let x = value as! [String: Any]
            let configuration = ElevenLabsSpeechConfiguration(apiKey: "k", voiceID: x["voice"] as? String, modelID: x["model"] as! String, outputFormat: x["format"] as! String)
            return t(configuration.speechURL()?.absoluteString ?? "nil")
        }),
        ("replies", { n(PickyMutedSpeechPlaybackProvider.displayDuration(for: $0 as! String)) }),
    ]
    return kinds.flatMap { key, answer in (input[key] as! [Any]).map { answer($0).written } }
}
