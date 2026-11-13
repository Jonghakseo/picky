//
//  PickyMainAgentConversationStore.swift
//  Picky
//
//  Owner of the main Picky agent's transcript, Pi session location, and model
//  option list as reported by picky-agentd. Owns model refresh requests and their
//  errors; CompanionManager applies daemon events and observes the transcript.
//

import Combine
import Foundation

@MainActor
final class PickyMainAgentConversationStore: ObservableObject {
    static let messageRetention = 100

    @Published private(set) var messages: [PickyMainAgentMessage] = []
    /// An empty initial list is not yet evidence that a saved reply is missing.
    @Published private(set) var hasLoadedMessages = false
    /// Both fields are nil until the daemon has started a real Pi session for
    /// the main agent. Drives "Copy resume command".
    @Published private(set) var sessionInfo = PickyMainAgentSessionInfo()
    @Published private(set) var modelOptions: [PickyMainAgentModelOption] = []
    @Published private(set) var isLoadingModelOptions = false
    /// Whether the daemon has answered a model list since launch. Before that an
    /// empty list says nothing about the user's accounts.
    @Published private(set) var hasLoadedModelOptions = false
    @Published private(set) var modelOptionsError: String?
    /// What each Task level runs on automatic, for the settings screen. Nil
    /// until the daemon has a main model to derive it from.
    @Published private(set) var automaticTaskModels: PickyMainTaskAutomaticModels?

    private let modelRefreshTimeout: Duration
    private var modelRefreshGeneration: UInt64 = 0
    private var modelTimeoutTask: Task<Void, Never>?

    init(modelRefreshTimeout: Duration = .seconds(15)) {
        self.modelRefreshTimeout = modelRefreshTimeout
    }

    deinit { modelTimeoutTask?.cancel() }

    /// Consumes the transcript and model frames owned by this store.
    func apply(_ event: PickyEvent) {
        switch event {
        case .mainMessagesSnapshot(let messages): replaceMessages(messages)
        case .mainMessageAppended(let message): appendMessage(message)
        case .mainAgentSessionInfoUpdated(let path, let cwd): updateSessionInfo(sessionFilePath: path, cwd: cwd)
        case .mainAgentModelsSnapshot(let models): applyModelOptions(models)
        case .mainTaskModelPresets(let models): applyAutomaticTaskModels(models)
        default: break
        }
    }

    func replaceMessages(_ snapshot: [PickyMainAgentMessage]) {
        messages = Array(snapshot.suffix(Self.messageRetention))
        hasLoadedMessages = true
    }

    func appendMessage(_ message: PickyMainAgentMessage) {
        messages = Array((messages + [message]).suffix(Self.messageRetention))
    }

    func clearMessages() {
        messages = []
        hasLoadedMessages = true
    }

    func updateSessionInfo(sessionFilePath: String?, cwd: String?) {
        sessionInfo = PickyMainAgentSessionInfo(sessionFilePath: sessionFilePath, cwd: cwd)
    }

    func refreshModelOptions(using client: any PickyAgentClient) {
        beginLoadingModelOptions()
        let generation = modelRefreshGeneration
        Task { [weak self] in
            do {
                try await client.send(PickyCommandEnvelope(type: .listMainAgentModels))
            } catch {
                guard let self, self.modelRefreshGeneration == generation, self.isLoadingModelOptions else { return }
                self.failLoadingModelOptions(message: error.localizedDescription)
                print("⚠️ Failed to list Picky models: \(error.localizedDescription)")
            }
            // Model presets share this refresh boundary with the settings UI.
            try? await client.send(PickyCommandEnvelope(type: .getMainTaskModelPresets))
        }
    }

    func beginLoadingModelOptions() {
        modelRefreshGeneration &+= 1
        modelTimeoutTask?.cancel()
        modelOptionsError = nil
        isLoadingModelOptions = true
        let generation = modelRefreshGeneration
        modelTimeoutTask = Task { [weak self, timeout = modelRefreshTimeout] in
            do { try await Task.sleep(for: timeout) } catch { return }
            guard let self, self.modelRefreshGeneration == generation, self.isLoadingModelOptions else { return }
            self.failLoadingModelOptions()
        }
    }

    /// The daemon connection dropped, which says nothing about the user's
    /// accounts. The `.connected` handler asks for the list again, so a lookup
    /// that has no answer yet keeps waiting with no timeout, and a request whose
    /// send fails with the drop reports nothing. An answered list stays as it is.
    func awaitReconnect() {
        modelRefreshGeneration &+= 1
        modelTimeoutTask?.cancel()
        modelTimeoutTask = nil
        modelOptionsError = nil
        isLoadingModelOptions = !hasLoadedModelOptions
    }

    func applyModelOptions(_ options: [PickyMainAgentModelOption]) {
        modelTimeoutTask?.cancel()
        modelTimeoutTask = nil
        modelOptionsError = nil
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

    func failLoadingModelOptions(message: String? = nil) {
        modelTimeoutTask?.cancel()
        modelTimeoutTask = nil
        modelOptionsError = message ?? L10n.t("onboarding.model.checkFailed")
        isLoadingModelOptions = false
    }

    /// A daemon without a main model yet answers with nil; keep the last known
    /// value rather than flashing back to an unlabeled Automatic.
    func applyAutomaticTaskModels(_ models: PickyMainTaskAutomaticModels?) {
        guard let models else { return }
        automaticTaskModels = models
    }
}
