import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMainAgentConversationStoreTests {
    private func message(_ text: String) -> PickyMainAgentMessage {
        PickyMainAgentMessage(role: .assistant, text: text, createdAt: Date(timeIntervalSince1970: 1_000))
    }

    @Test func transcriptKeepsOnlyTheNewestRetainedMessages() {
        let store = PickyMainAgentConversationStore()
        let retention = PickyMainAgentConversationStore.messageRetention
        #expect(!store.hasLoadedMessages)

        store.replaceMessages((0..<(retention + 5)).map { message("m\($0)") })
        #expect(store.hasLoadedMessages)
        #expect(store.messages.count == retention)
        #expect(store.messages.first?.text == "m5")

        store.appendMessage(message("tail"))
        #expect(store.messages.count == retention)
        #expect(store.messages.last?.text == "tail")
        #expect(store.messages.first?.text == "m6")

        store.clearMessages()
        #expect(store.messages.isEmpty)
    }

    @Test func modelOptionsLoadingFlagFollowsSnapshotAndFailure() {
        let store = PickyMainAgentConversationStore()
        store.beginLoadingModelOptions()
        #expect(store.isLoadingModelOptions)

        store.failLoadingModelOptions(message: "offline")
        #expect(!store.isLoadingModelOptions)
        #expect(store.modelOptionsError == "offline")

        store.beginLoadingModelOptions()
        #expect(store.modelOptionsError == nil)
        store.applyModelOptions([])
        #expect(!store.isLoadingModelOptions)
    }

    @Test func failedModelQueryLeavesLoadingAndCanRetryThroughTheClient() async {
        let store = PickyMainAgentConversationStore()
        let client = FakePickyAgentClient()
        client.shouldThrowOnSend = true
        store.refreshModelOptions(using: client)
        for _ in 0..<100 where store.isLoadingModelOptions {
            try? await Task.sleep(for: .milliseconds(5))
        }
        #expect(!store.isLoadingModelOptions)
        #expect(store.modelOptionsError != nil)
        #expect(!store.hasNoUsableModels)

        client.shouldThrowOnSend = false
        client.beforeSend = { command in
            guard command.type == .listMainAgentModels else { return }
            await MainActor.run {
                store.apply(.mainAgentModelsSnapshot([
                    .init(provider: "fixture", modelId: "test", displayName: "Test", pattern: "fixture/test")
                ]))
            }
        }
        store.refreshModelOptions(using: client)
        for _ in 0..<100 where !store.hasLoadedModelOptions {
            try? await Task.sleep(for: .milliseconds(5))
        }
        #expect(store.modelOptionsError == nil)
        #expect(!store.isLoadingModelOptions)
        #expect(store.modelOptions.map(\.pattern) == ["fixture/test"])
    }

    @Test func unansweredModelQueryBecomesRetryableInsteadOfCheckingForever() async {
        let store = PickyMainAgentConversationStore(modelRefreshTimeout: .milliseconds(5))
        let client = FakePickyAgentClient()
        store.refreshModelOptions(using: client)
        for _ in 0..<100 where store.isLoadingModelOptions {
            try? await Task.sleep(for: .milliseconds(5))
        }
        #expect(!store.isLoadingModelOptions)
        #expect(store.modelOptionsError != nil)
        #expect(!store.hasLoadedModelOptions)
        #expect(client.sentCommands.contains { $0.type == .listMainAgentModels })

        // A valid late reply resolves the error; timing out never sends another request.
        store.apply(.mainAgentModelsSnapshot([]))
        #expect(store.modelOptionsError == nil)
        #expect(store.hasNoUsableModels)
        #expect(client.sentCommands.filter { $0.type == .listMainAgentModels }.count == 1)
    }

    /// The setup card asks for an AI account only once the daemon has answered:
    /// before that, or after a failed request, an empty list proves nothing.
    @Test func noUsableModelsOnlyAfterTheDaemonAnsweredWithAnEmptyList() {
        let store = PickyMainAgentConversationStore()
        #expect(!store.hasNoUsableModels)

        store.beginLoadingModelOptions()
        store.failLoadingModelOptions()
        #expect(!store.hasNoUsableModels)

        store.applyModelOptions([])
        #expect(store.hasNoUsableModels)

        store.applyModelOptions([
            PickyMainAgentModelOption(provider: "anthropic", modelId: "claude-opus-5", displayName: "Claude Opus 5", pattern: "anthropic/claude-opus-5")
        ])
        #expect(!store.hasNoUsableModels)
    }

    /// A reply Picky authored for a refused sign-in reads in Picky's words in
    /// the conversation, while the stored text keeps the daemon's fallback.
    @Test func mainReplyForARefusedSignInDisplaysPickysSentence() throws {
        let json = #"""
        {"role":"assistant","text":"No API key found for anthropic.","createdAt":"2026-05-05T00:00:00.000Z","presentation":{"code":"providerAuthRequired"}}
        """#
        let refused = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyMainAgentMessage.self, from: Data(json.utf8))

        #expect(refused.text == "No API key found for anthropic.")
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(refused.displayText == "AI 계정 연결이 필요해 요청을 보내지 못했어요. 설정의 계정 연결에서 계정을 연결한 뒤 다시 요청해 주세요.")
        }
        #expect(message("Plain reply").displayText == "Plain reply")
    }
}
