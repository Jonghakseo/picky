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

        store.replaceMessages((0..<(retention + 5)).map { message("m\($0)") })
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

        store.failLoadingModelOptions()
        #expect(!store.isLoadingModelOptions)

        store.beginLoadingModelOptions()
        store.applyModelOptions([])
        #expect(!store.isLoadingModelOptions)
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
