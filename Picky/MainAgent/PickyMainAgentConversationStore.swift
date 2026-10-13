//
//  PickyMainAgentConversationStore.swift
//  Picky
//
//  Owner of the main Picky agent's transcript, Pi session location, and model
//  option list as reported by picky-agentd. Pure state: CompanionManager applies
//  daemon events here and subscribes for side effects (Quick Input transcript).
//

import Combine
import Foundation

@MainActor
final class PickyMainAgentConversationStore: ObservableObject {
    static let messageRetention = 100

    @Published private(set) var messages: [PickyMainAgentMessage] = []
    /// Both fields are nil until the daemon has started a real Pi session for
    /// the main agent. Drives "Copy resume command".
    @Published private(set) var sessionInfo = PickyMainAgentSessionInfo()
    @Published private(set) var modelOptions: [PickyMainAgentModelOption] = []
    @Published private(set) var isLoadingModelOptions = false
    /// Whether the daemon has answered a model list since launch. Before that an
    /// empty list says nothing about the user's accounts.
    @Published private(set) var hasLoadedModelOptions = false
    /// What each Task level runs on automatic, for the settings screen. Nil
    /// until the daemon has a main model to derive it from.
    @Published private(set) var automaticTaskModels: PickyMainTaskAutomaticModels?

    func replaceMessages(_ snapshot: [PickyMainAgentMessage]) {
        messages = Array(snapshot.suffix(Self.messageRetention))
    }

    func appendMessage(_ message: PickyMainAgentMessage) {
        messages = Array((messages + [message]).suffix(Self.messageRetention))
    }

    func clearMessages() {
        messages = []
    }

    func updateSessionInfo(sessionFilePath: String?, cwd: String?) {
        sessionInfo = PickyMainAgentSessionInfo(sessionFilePath: sessionFilePath, cwd: cwd)
    }

    func beginLoadingModelOptions() {
        isLoadingModelOptions = true
    }

    func applyModelOptions(_ options: [PickyMainAgentModelOption]) {
        modelOptions = options
        isLoadingModelOptions = false
        hasLoadedModelOptions = true
    }

    /// The daemon lists only models Pi can authenticate (OAuth sign-ins, API
    /// keys, and environment keys alike), so an answered empty list means no
    /// request can run until an account is connected.
    var hasNoUsableModels: Bool {
        hasLoadedModelOptions && modelOptions.isEmpty
    }

    func failLoadingModelOptions() {
        isLoadingModelOptions = false
    }

    /// A daemon without a main model yet answers with nil; keep the last known
    /// value rather than flashing back to an unlabeled Automatic.
    func applyAutomaticTaskModels(_ models: PickyMainTaskAutomaticModels?) {
        guard let models else { return }
        automaticTaskModels = models
    }
}
