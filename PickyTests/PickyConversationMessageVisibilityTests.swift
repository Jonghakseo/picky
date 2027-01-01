import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyConversationMessageVisibilityTests {
    @Test func onlyKnownBackgroundToolMessagesAndLifecycleNoticesAreHidden() {
        for type in ["bash-async-completion", "subagent-tool"] {
            #expect(PickyConversationBubbleKind(message: message(type, customType: type)) == .hiddenActivity)
        }
        for text in ["Started subagent #1: searcher", "Resumed subagent #12: worker",
                     "subagent tool run #1 (searcher) completed", "subagent tool run #2 (worker) failed",
                     "subagent tool run #2 aborted: Cancelled", "subagent batch batch-1 finished with errors"] {
            #expect(PickyConversationBubbleKind(message: message(text, notifyType: .info)) == .hiddenActivity)
        }
        for text in ["Extension ready", "Use subagent to investigate", "Started subagent service",
                     "subagent tool run has no ID", "Please inspect bash_async output"] {
            #expect(PickyConversationBubbleKind(message: message(text, notifyType: .info)) == .notify)
        }
        // A tagged third-party extension is authoritative even if its text quotes a tool notice.
        #expect(PickyConversationBubbleKind(message: message("Started subagent #1: searcher",
            customType: "other-extension", notifyType: .info)) == .notify)
        for type in ["web-search-content-ready", "subagent-command", "subagent-tool-extra"] {
            guard case .extensionCustomMessage = PickyConversationBubbleKind(message: message("Result", customType: type)) else {
                Issue.record("Unrelated extension/command must remain visible: \(type)")
                continue
            }
        }
        for kind in [PickySessionMessageKind.userText, .agentText] {
            #expect(PickyConversationMessageVisibility.isVisible(message(
                "subagent tool run #1 (searcher) completed", kind: kind, customType: "subagent-tool")))
        }
    }

    @Test func v2JournalRetainsBackgroundRecordsWhileTheRenderedConversationOmitsOnlyDuplicates() throws {
        let storage = PickyRegistrySessionProjectionStorage()
        let model = PickyProjectionReplayFixtures.makeViewModel(sessionProjectionStorage: storage)
        let store = storage.registry.sessionStore(sessionID: "session")
        var invocation = message("Delegated", id: "invocation", kind: .subagentInvocation)
        invocation.subagentInvocation = .init(invocationId: "tool-1", action: .run,
            planned: [.init(agent: "searcher", task: "Inspect project")])
        let records = [
            message("Run both tools", id: "user", kind: .userText),
            invocation,
            message("Started subagent #1: searcher", id: "start", notifyType: .info),
            message("[bash_async job-1] completed", id: "bash", customType: "bash-async-completion"),
            message("subagent tool run #1 (searcher) completed", id: "done", notifyType: .info),
            message("[subagent:searcher#1] completed", id: "subagent", customType: "subagent-tool"),
            message("Web content ready", id: "other-custom", customType: "web-search-content-ready"),
            message("Other extension is ready", id: "other-notify", notifyType: .info),
            message("bash_async and subagent both finished; here are the results", id: "answer", kind: .agentText),
        ]
        var session = PickyProjectionReplayFixtures.bootstrapSession(id: "session", index: 0,
            status: .running, archived: false, messages: records, messageJournalAvailable: true)
        session.asyncTasks = [PickyAsyncTaskShelfFixtures.task("active-work")]
        session.completionTickets = []
        session.asyncWorkSummary = PickyAsyncTaskShelfFixtures.summary()
        for revision in [1, 2] {
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            let projection = try JSONSerialization.jsonObject(with: encoder.encode(session))
            let data = try JSONSerialization.data(withJSONObject: ["sessionId": session.id, "epoch": "test-epoch",
                "revision": revision, "complete": true, "omittedFields": [], "projection": projection])
            let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: data)
            #expect(storage.applyProjectionSnapshot(snapshot, archived: false) != nil)
            let list = PickyConversationListView(session: try #require(PickyConversationStoreResolver.card(from: store)),
                viewModel: model, conversationStore: store.conversationStore)
            #expect(list.visibleMessages.map(\.id) == ["user", "other-custom", "other-notify", "answer"])
            #expect(list.renderSnapshot.subagentInvocationBubbleCount == 0)
            #expect(list.renderSnapshot.extensionCustomMessageBubbleCount == 1)
            #expect(list.renderSnapshot.notifyBubbleCount == 1)
            #expect(list.hiddenHistoryCount == 0, "Suppressed status rows must not create a more-history affordance")
            #expect(store.conversationStore.orderedMessageIDs == records.map(\.id), "The journal is not deleted or rewritten")
            guard case .loaded(let detail) = store.asyncTaskStore.detailState else {
                Issue.record("Background work must still reach the footer store")
                return
            }
            #expect(detail.tasks.map(\.taskId) == ["active-work"])
        }
    }

    @Test func savedLinesOfStopsForAMessageAreHiddenWhileTheUsersStopAndFailuresStay() throws {
        // Decoded from the saved form, so the code travels the way a reopened conversation brings it.
        let records = try JSONDecoder.pickyAgentProtocolDecoder().decode([PickySessionMessage].self, from: Data("""
        [
          {"id":"request","kind":"user_text","createdAt":"2027-01-01T00:00:00.000Z","text":"Make slides"},
          {"id":"tools-1","kind":"agent_activity","createdAt":"2027-01-01T00:00:10.000Z","activitySnapshot":{"bash":2}},
          {"id":"stop-1","kind":"system","createdAt":"2027-01-01T00:00:11.000Z","text":"Stopped the work to deliver your message","presentation":{"code":"turnStoppedForMessage"}},
          {"id":"message-1","kind":"user_text","createdAt":"2027-01-01T00:00:12.000Z","text":"As HTML"},
          {"id":"stop-2","kind":"system","createdAt":"2027-01-01T00:00:13.000Z","text":"Stopped the work to deliver your message","presentation":{"code":"turnStoppedForMessage"}},
          {"id":"message-2","kind":"user_text","createdAt":"2027-01-01T00:00:14.000Z","text":"Local only"},
          {"id":"failure","kind":"agent_error","createdAt":"2027-01-01T00:00:15.000Z","errorMessage":"The model is overloaded."},
          {"id":"restart","kind":"system","createdAt":"2027-01-01T00:00:16.000Z","text":"Interrupted","presentation":{"code":"sessionInterruptedByRestart"}},
          {"id":"user-stop","kind":"system","createdAt":"2027-01-01T00:00:17.000Z","text":"Cancelled by user","presentation":{"code":"sessionCancelledByUser"}}
        ]
        """.utf8))
        let storage = PickyRegistrySessionProjectionStorage()
        let model = PickyProjectionReplayFixtures.makeViewModel(sessionProjectionStorage: storage)
        let session = PickyProjectionReplayFixtures.bootstrapSession(id: "session", index: 0,
            status: .cancelled, archived: false, messages: records, messageJournalAvailable: true)
        let list = PickyConversationListView(session: PickySessionListViewModel.SessionCard(session: session), viewModel: model)

        #expect(list.visibleMessages.map(\.id) == ["request", "tools-1", "message-1", "message-2", "failure", "restart", "user-stop"])
        #expect(records.filter { PickyConversationBubbleKind(message: $0) == .hiddenActivity }.map(\.id) == ["stop-1", "stop-2"])
        #expect(list.hiddenHistoryCount == 0)
    }

    private func message(_ text: String, id: String = "message", kind: PickySessionMessageKind = .system,
                         customType: String? = nil, notifyType: PickyExtensionNotifyType? = nil) -> PickySessionMessage {
        var message = PickySessionMessage(id: id, kind: kind, createdAt: Date(timeIntervalSince1970: 1),
            originatedBy: .piExtension, text: text, question: nil, cancelledAt: nil,
            activitySnapshot: nil, errorContext: nil, errorMessage: nil, customType: customType)
        message.notifyType = notifyType
        return message
    }
}
