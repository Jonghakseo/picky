//
//  ProtocolContractTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct ProtocolContractTests {
    @Test func asyncControlWirePreservesRequestAndOwnerApprovalIdentity() throws {
        let urls = try fixtureURLs(in: "contracts/protocol")
        func data(_ name: String) throws -> Data {
            try Data(contentsOf: #require(urls.first { $0.lastPathComponent == name }))
        }
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let contextCommand = try decoder.decode(PickyCommandEnvelope.self, from: data("get-async-control-context.command.json"))
        let envelope = try decoder.decode(PickyCommandEnvelope.self, from: data("async-task-command.command.json"))
        let nested = try #require(envelope.command)
        #expect(envelope.type == .asyncTaskCommand)
        #expect(envelope.id != nested.requestId)
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder().encode(envelope)) == envelope)
        let contextEvent = try decoder.decode(PickyEventEnvelope.self, from: data("async-control-context.event.json"))
        guard case .asyncControlContext(let context) = contextEvent.event else { Issue.record("Missing context decoder"); return }
        #expect(context.requestId == contextCommand.id)
        #expect(context.hasCompleteCoverage)
        #expect(context.requiresArchiveChoice == false)
        #expect(context.releasesRuntime == true)
        #expect(!context.runtimeReleaseIsNotHere)
        let primaryEvent = try decoder.decode(PickyEventEnvelope.self, from: data("async-control-context-primary.event.json"))
        guard case .asyncControlContext(let primaryContext) = primaryEvent.event else { Issue.record("Missing primary context decoder"); return }
        #expect(primaryContext.releasesRuntime == false)
        #expect(primaryContext.runtimeReleaseIsNotHere)
        let resultEvent = try decoder.decode(PickyEventEnvelope.self, from: data("async-task-command-result.event.json"))
        guard case .asyncTaskCommandResult(let result) = resultEvent.event else { Issue.record("Missing nested result decoder"); return }
        #expect(result.requestId == nested.requestId)
        #expect(result.operationId != result.requestId)
        #expect(result.releaseApproval == context.releasePrepared)
        #expect(result.workRevision == result.releaseApproval?.workRevision)
        #expect(result.workRevision > nested.workRevision)
        #expect(result.controlGeneration == result.releaseApproval?.controlGeneration)
    }

    /// The Host's removal frame (agentd/src/host/session-removal-protocol.ts): it names the session and nothing else.
    @Test func theHostsSessionRemovalFrameDecodesToTheSessionItNames() throws {
        let urls = try fixtureURLs(in: "contracts/session-removal")
        let url = try #require(urls.first { $0.lastPathComponent == "session-projection-removed.event.json" })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: url))
        #expect(envelope.event == .sessionProjectionRemoved(sessionId: "session-1"))
    }

    @Test(arguments: ["prepare", "execute"])
    func quiescentArchiveCommandsRoundTrip(requirement: String) throws {
        let urls = try fixtureURLs(in: "contracts/protocol")
        let url = try #require(urls.first { $0.lastPathComponent == "async-task-archive-\(requirement)-quiescent.command.json" })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let envelope = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: url))
        #expect(envelope.command?.requireQuiescence == true)
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder().encode(envelope)) == envelope)
        var legacy = envelope
        legacy.command?.requireQuiescence = nil
        let encoded = try JSONEncoder().encode(legacy)
        let object = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        #expect((object["command"] as? [String: Any])?["requireQuiescence"] == nil)
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: encoded).command?.requireQuiescence == nil)
        var explicit = envelope
        explicit.command?.requireQuiescence = false
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder().encode(explicit)) == explicit)
    }

    @Test func mainAgentDisplayNameCommandIsSessionlessAndRoundTrips() throws {
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "set-main-agent-display-name.request.json"
        })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let command = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: fixture))
        #expect(command.type == .setMainAgentDisplayName)
        #expect(command.sessionId == nil)
        #expect(command.mainAgentDisplayName == "루미")
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder().encode(command)) == command)
    }

    @Test func adoptSessionArchiveCommandNamesTheSessionAndNothingElse() throws {
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "adopt-session-archive.request.json"
        })
        let command = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: Data(contentsOf: fixture))
        #expect(command == PickyCommandEnvelope(id: "archive-handover-001", type: .adoptSessionArchive, sessionId: "pickle-1"))
        #expect(PickyArchiveHandoverCommandID.owns(command.id))
    }

    @Test func commitRuntimeReleaseCommandCarriesTheApprovalsTokenAndInstanceIds() throws {
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "commit-runtime-release.request.json"
        })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let command = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: fixture))
        #expect(command.type == .commitRuntimeRelease)
        #expect(command.sessionId == "pickle-1")
        #expect(command.releaseToken == "release-token-1")
        #expect(command.daemonInstanceId == "daemon-instance-1")
        #expect(command.runtimeInstanceId == "runtime-instance-1")
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder().encode(command)) == command)
    }

    @Test func namedEmptyPickleCommandFixtureCarriesItsSessionIdAndRoundTrips() throws {
        let urls = try fixtureURLs(in: "contracts/protocol")
        let named = try #require(urls.first { $0.lastPathComponent == "create-empty-pickle-session-named.request.json" })
        let unnamed = try #require(urls.first { $0.lastPathComponent == "create-empty-pickle-session.request.json" })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let command = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: named))
        #expect(command.type == .createEmptyPickleSession)
        #expect(command.sessionId == "session-manual-pickle-001")
        #expect(command.dockGroupId == "group-001")
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder.pickyAgentProtocolEncoder().encode(command)) == command)
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: unnamed)).sessionId == nil)
        let inWorktree = try #require(urls.first { $0.lastPathComponent == "create-empty-pickle-session-new-worktree.request.json" })
        let worktreeCommand = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: inWorktree))
        #expect(worktreeCommand.newWorktree == true)
        #expect(command.newWorktree == nil)
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder.pickyAgentProtocolEncoder().encode(worktreeCommand)) == worktreeCommand)
    }

    @Test func warmSessionHintFixtureDecodesAndRoundTrips() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "warm-session.request.json" })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let command = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: url))
        #expect(command.type == .warmSession)
        #expect(command.sessionId == "session-001")
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder.pickyAgentProtocolEncoder().encode(command)) == command)
    }

    @Test func namedHandoffPickleCommandFixtureCarriesItsSessionIdAndRoundTrips() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "create-pickle-from-handoff-named.request.json" })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let command = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: url))
        #expect(command.type == .createPickleFromHandoff)
        #expect(command.sessionId == "session-handoff-pickle-001")
        #expect(command.title == "Handoff investigation")
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder.pickyAgentProtocolEncoder().encode(command)) == command)
    }

    @Test func commandFanoutEventFixtureDecodes() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "command-fanout.event.json" })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: url))
        guard case .commandFanout(let fanout) = envelope.event else { Issue.record("Missing commandFanout decoder"); return }
        #expect(fanout == PickyCommandFanoutEvent(commandId: "cmd-reload-plugins", daemonCount: 3))
    }

    @Test func exposesCurrentProtocolVersion() {
        #expect(pickyAgentProtocolVersion == "2026-08-25")
    }

    @Test func decodesStructuredQuestionHistoryAndLegacyResults() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "tool-history-detail-result.event.json"
        })
        let data = try Data(contentsOf: url)
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let result = try decoder.decode(PickyToolHistoryDetailResult.self, from: data)
        let structured = try #require(result.structuredResult)
        let answer = try #require(JSONSerialization.jsonObject(with: Data(structured.utf8)) as? [String: Any])
        let value = try #require(answer["value"] as? [String: Any])
        #expect(value["choices"] as? [String] == ["first, second", "third"])
        #expect(value["notes"] as? String == "line one\nline two | exact")
        #expect(answer["cancelled"] as? Bool == false)

        var legacy = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        legacy.removeValue(forKey: "structuredResult")
        let legacyResult = try decoder.decode(PickyToolHistoryDetailResult.self, from: JSONSerialization.data(withJSONObject: legacy))
        #expect(legacyResult.structuredResult == nil)
        #expect(legacyResult.text == result.text)
    }

    @Test func decodesToolDisplayDetailsBesideTheResultText() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "tool-history-detail-display-details.event.json"
        })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let result = try decoder.decode(PickyToolHistoryDetailResult.self, from: Data(contentsOf: url))
        let details = try #require(result.details)
        let object = try #require(JSONSerialization.jsonObject(with: Data(details.utf8)) as? [String: Any])
        #expect(object["diff"] as? String == "   1 keep\n-  2 old line\n+  2 new line")
        #expect(result.text == "Successfully replaced 1 block(s) in /tmp/project/app.ts.")
    }

    @Test func decodesJSONToolResultMetadataAndLegacyPayloads() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let fixture = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-tool-json-result.event.json"
        })
        let envelope = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))
        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .toolUpsert(let tool) = transaction.mutations.first else {
            Issue.record("Expected a toolUpsert projection mutation")
            return
        }
        #expect(tool.preview == #"{"items":[..."#)
        #expect(tool.resultPreview == #"{"items":[..."#)
        #expect(tool.resultJSONPreview == #"{"items":[]}"#)
        #expect(tool.resultPreviewTruncated == true)
        #expect(tool.resultPreviewRepaired == true)

        let legacy = #"{"toolCallId":"legacy","name":"read","status":"succeeded","resultPreview":"plain"}"#
        let legacyTool = try decoder.decode(PickyToolActivity.self, from: Data(legacy.utf8))
        #expect(legacyTool.resultJSONPreview == nil)
        #expect(legacyTool.resultPreviewTruncated == nil)
        #expect(legacyTool.resultPreviewRepaired == nil)
    }

    @Test func decodesExtensionCustomTypeOnSystemMessages() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-message-custom-type.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyEventEnvelope.self, from: Data(contentsOf: url))

        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .messageAppend(let message) = transaction.mutations.first else {
            Issue.record("Expected a messageAppend projection mutation")
            return
        }
        #expect(message.customType == "bash-async-completion")

        let untagged = #"{"id":"m","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"plain"}"#
        let legacy = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickySessionMessage.self, from: Data(untagged.utf8))
        #expect(legacy.customType == nil)
    }

    @Test func decodesScreenContextSentWithUserMessage() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-message-screen-context.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyEventEnvelope.self, from: Data(contentsOf: url))

        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .messageAppend(let message) = transaction.mutations.first else {
            Issue.record("Expected a messageAppend projection mutation")
            return
        }
        let screenContext = try #require(message.screenContext)
        #expect(screenContext.screenshots.map(\.path) == [
            "/tmp/Picky/Screenshots/ctx-001/shot-1.jpg",
            "/tmp/Picky/Screenshots/ctx-001/shot-2.jpg",
        ])
        #expect(screenContext.screenshots.first?.isCursorScreen == true)
        #expect(screenContext.screenshots.first?.widthInPixels == 3024)
        #expect(screenContext.appName == "Safari")
        #expect(screenContext.selectedText == "Marks are mapped into the screenshot.")
        #expect(screenContext.capturedAt == "2026-10-24T05:39:58.000Z")

        let mainJSON = #"{"role":"user","text":"look","createdAt":"2026-10-24T05:40:00.000Z","screenContext":{"screenshots":[{"path":"/tmp/a.jpg"}]}}"#
        let mainMessage = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyMainAgentMessage.self, from: Data(mainJSON.utf8))
        #expect(mainMessage.screenContext?.screenshots.map(\.path) == ["/tmp/a.jpg"])
    }

    @Test func decodesInboxItemReferenceSentWithUserMessage() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-message-inbox-item.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyEventEnvelope.self, from: Data(contentsOf: url))

        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .messageAppend(let message) = transaction.mutations.first else {
            Issue.record("Expected a messageAppend projection mutation")
            return
        }
        #expect(message.inboxItem == PickyInboxItemReference(id: "inbox-item-001", title: "Weekly release: follow up on the rollout"))

        let mainJSON = #"{"role":"user","text":"look","createdAt":"2026-11-02T05:40:00.000Z","inboxItem":{"id":"inbox-item-001","title":"Weekly release"}}"#
        let mainMessage = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyMainAgentMessage.self, from: Data(mainJSON.utf8))
        #expect(mainMessage.inboxItem?.id == "inbox-item-001")

        // A journal entry from before the field existed still loads, with no reference.
        let olderJSON = #"{"role":"user","text":"look","createdAt":"2026-11-02T05:40:00.000Z"}"#
        let older = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyMainAgentMessage.self, from: Data(olderJSON.utf8))
        #expect(older.inboxItem == nil)
        #expect(older.meeting == nil)

        let meetingJSON = #"{"role":"user","text":"쓰레드 열어줘","createdAt":"2026-11-02T05:40:00.000Z","meeting":{"id":"m_0123456789","title":"클로드 이관 논의"}}"#
        let meetingMessage = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyMainAgentMessage.self, from: Data(meetingJSON.utf8))
        #expect(meetingMessage.meeting == PickyMeetingReference(id: "m_0123456789", title: "클로드 이관 논의"))
    }

    @Test func decodesTheMessageAUserMessageRepliedToAndDropsABrokenOne() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-message-reply-to.event.json"
        })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let envelope = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: url))
        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .messageAppend(let message) = transaction.mutations.first else {
            Issue.record("Expected a messageAppend projection mutation")
            return
        }
        #expect(message.replyTo == PickyReplyReference(role: .assistant, text: "Deploy on Friday, after the release notes are merged.", partial: true))

        // A broken reply (unknown role, empty excerpt) is dropped and the message still loads, on both message kinds.
        let brokenSession = #"{"id":"m1","kind":"user_text","createdAt":"2026-12-14T03:40:00.000Z","text":"Why?","replyTo":{"role":"robot","excerpt":""}}"#
        let session = try decoder.decode(PickySessionMessage.self, from: Data(brokenSession.utf8))
        #expect(session.text == "Why?")
        #expect(session.replyTo == nil)
        let brokenMain = #"{"role":"user","text":"Why?","createdAt":"2026-12-14T03:40:00.000Z","replyTo":{"role":"user","excerpt":"   "}}"#
        #expect(try decoder.decode(PickyMainAgentMessage.self, from: Data(brokenMain.utf8)).replyTo == nil)
        // A message from before the field existed loads with none.
        let older = #"{"role":"user","text":"Why?","createdAt":"2026-12-14T03:40:00.000Z"}"#
        #expect(try decoder.decode(PickyMainAgentMessage.self, from: Data(older.utf8)).replyTo == nil)

        // A follow-up the Mac sends carries the reply on its context, as agentd reads it.
        let command = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "follow-up-reply.request.json" })
        let followUp = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: command))
        #expect(followUp.context?.replyTo?.role == .assistant)
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(PickyContextPacket.reply(try #require(PickyReplyReference(role: .user, text: " a\r\n\n\n\nb "))))) as? [String: Any]
        #expect((encoded?["replyTo"] as? [String: Any])?["excerpt"] as? String == "a\n\nb")
    }

    @Test func decodesPickyAuthoredMessagePresentationFromFixture() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-message-presentation.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyEventEnvelope.self, from: Data(contentsOf: url))

        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .messageAppend(let message) = transaction.mutations.first else {
            Issue.record("Expected a messageAppend projection mutation")
            return
        }
        #expect(message.presentation?.code == .sessionCompactionFailed)
        #expect(message.presentation?.params?.detail == "Summarization request timed out.")
        #expect(message.presentation?.params?.contextTokens == 190_000)
        #expect(message.presentation?.params?.contextWindowTokens == 200_000)
        // The English wording stays on the message for the CLI and for clients that do not
        // know the code.
        #expect(message.text?.hasPrefix("Auto-compaction failed") == true)

        let untagged = #"{"id":"m","kind":"system","createdAt":"2026-05-05T00:00:00.000Z","text":"plain"}"#
        let legacy = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickySessionMessage.self, from: Data(untagged.utf8))
        #expect(legacy.presentation == nil)
    }

    @Test func decodesPullRequestNotePresentationFromFixture() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-message-github-presentation.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyEventEnvelope.self, from: Data(contentsOf: url))

        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .messageAppend(let message) = transaction.mutations.first else {
            Issue.record("Expected a messageAppend projection mutation")
            return
        }
        #expect(message.presentation?.code == .githubPullRequestMerged)
        #expect(message.presentation?.params?.number == 6296)
        #expect(message.presentation?.params?.method == .squash)
        #expect(message.presentation?.params?.remoteBranchDeleted == true)
        // The English line stays for the Pickle, the CLI, and apps that do not know the code.
        #expect(message.text?.hasPrefix("The user merged PR #6296 (squash).") == true)
    }

    @Test(arguments: [false, true]) func decodesTaskResultReplyKindFromTheDaemon(failed: Bool) throws {
        let name = failed ? "quick-reply-task-completion-failed.event.json" : "quick-reply-task-completion.event.json"
        let fixture = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == name
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))
        guard case .quickReply(let reply) = envelope.event else {
            Issue.record("Expected a quickReply event")
            return
        }
        // An unknown kind would decode as `.unknown` and the result would stay silent.
        #expect(reply.replyKind == .taskCompletion)
        #expect(reply.didStreamNarration == (failed ? nil : true))
        #expect(reply.isError == (failed ? true : nil))
    }

    @Test func decodesMainReplyStepWithoutCallingItFinal() throws {
        let fixture = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "quick-reply-main-step.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))
        guard case .quickReply(let reply) = envelope.event else { Issue.record("Expected a quickReply"); return }
        #expect(reply.isFinal == false)
        #expect(reply.replyKind == .main)
    }

    @Test func decodesRefusedSignInPresentationOnAMainReply() throws {
        let fixture = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "quick-reply-provider-auth-required.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))
        guard case .quickReply(let reply) = envelope.event else {
            Issue.record("Expected a quickReply event")
            return
        }
        #expect(reply.presentation?.code == .providerAuthRequired)
        // The daemon's own wording stays for readers that do not know the code.
        #expect(reply.text.hasPrefix("Authentication failed for"))
    }

    @Test func debugBridgePreservesInputCorrelationAcrossSharedFixtures() throws {
        let urls = try fixtureURLs(in: "contracts/protocol")
        func data(_ name: String) throws -> Data {
            try Data(contentsOf: #require(urls.first { $0.lastPathComponent == name }))
        }
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let request = try decoder.decode(PickyEventEnvelope.self, from: data("debug-app-requested.event.json"))
        guard case .debugAppRequested(let action) = request.event else {
            Issue.record("Missing debug request decoder")
            return
        }
        #expect(action.action == .text)
        #expect(action.commandId == "cmd-debug-text")
        let trace = try decoder.decode(PickyCommandEnvelope.self, from: data("publish-debug-trace.command.json"))
        let record = try #require(trace.records?.first)
        #expect(record.commandId == action.commandId)
        #expect(record.contextId == "context-debug-7")
        #expect(record.monotonicMs == 125.5)
        #expect(record.textLength == 7)
        let encoder = JSONEncoder.pickyAgentProtocolEncoder()
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: encoder.encode(trace)) == trace)
        let completion = try decoder.decode(PickyCommandEnvelope.self, from: data("complete-debug-app.command.json"))
        #expect(completion.requestId == action.requestId)
    }

    @Test func decodesEveryProtocolFixture() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let fixtures = try fixtureURLs(in: "contracts/protocol")
        #expect(!fixtures.isEmpty)

        for fixture in fixtures {
            let data = try Data(contentsOf: fixture)
            if fixture.lastPathComponent.hasSuffix(".event.json") {
                _ = try decoder.decode(PickyEventEnvelope.self, from: data)
            } else {
                _ = try decoder.decode(PickyCommandEnvelope.self, from: data)
            }
        }
    }

    @Test func decodesLegacyHubStatisticsSnapshotWithClassificationDisabled() throws {
        let json = Data("""
        {
          "id":"event-hub-statistics-legacy",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-09-01T00:00:00.000Z",
          "type":"hubStatisticsResult",
          "commandId":"cmd-hub-statistics",
          "ok":true,
          "snapshot":{"generatedAt":"2026-09-01T00:00:00.000Z","records":[],"usageSamples":[],"pendingClassificationCount":0}
        }
        """.utf8)
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)

        guard case .hubStatisticsResult(let result) = envelope.event else {
            Issue.record("Expected hubStatisticsResult event")
            return
        }
        #expect(result.snapshot?.classificationEnabled == false)
    }

    @Test func hubStatisticsUsageCarriesCacheReadsAndWritesWhenRecorded() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "hub-statistics-result.event.json" })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: url))
        guard case .hubStatisticsResult(let result) = envelope.event else {
            Issue.record("Expected hubStatisticsResult event")
            return
        }
        let sample = try #require(result.snapshot?.usageSamples.first)
        #expect(sample.cacheReadTokens == 15)
        #expect(sample.cacheWriteTokens == 5)
        #expect(sample.owner == .pickle)
        #expect(sample.costUsd == 0.0125)
        #expect(result.snapshot?.recentUsageSamples.first?.costUsd == 0.002)

        let legacy = Data(#"{"day":"2026-09-01","provider":"anthropic","model":"m","inputTokens":1,"outputTokens":2,"cacheTokens":3}"#.utf8)
        let unsplit = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyHubUsageSample.self, from: legacy)
        #expect(unsplit.cacheUsage == nil)
        #expect(unsplit.costUsd == nil)
    }

    @Test func decodesArtifactWithRawBacktickURL() throws {
        let json = """
        {
          "id":"artifact-preview",
          "kind":"link",
          "title":"Preview",
          "url":"https://pr-1234.preview.example.com`/`",
          "updatedAt":"2026-05-01T00:00:00.000Z"
        }
        """.data(using: .utf8)!

        let artifact = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyArtifact.self, from: json)

        #expect(artifact.id == "artifact-preview")
    }

    @Test func keepsProjectionSnapshotsWithArtifactsContainingRawBacktickURLs() throws {
        let json = """
        {
          "id":"event-projection-backtick-url",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-05-01T00:00:01.000Z",
          "type":"sessionProjectionSnapshot",
          "sessionId":"session-backtick-url",
          "epoch":"epoch-001",
          "revision":3,
          "complete":true,
          "omittedFields":[],
          "projection":{
            "id":"session-backtick-url",
            "title":"Session with preview link",
            "status":"completed",
            "cwd":"/tmp/backtick",
            "createdAt":"2026-05-01T00:00:00.000Z",
            "updatedAt":"2026-05-01T00:00:01.000Z",
            "logs":[],
            "tools":[],
            "artifacts":[{
              "id":"artifact-preview",
              "kind":"link",
              "title":"Preview",
              "url":"https://pr-1234.preview.example.com`/`",
              "updatedAt":"2026-05-01T00:00:00.000Z"
            }],
            "changedFiles":[]
          }
        }
        """.data(using: .utf8)!

        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)

        guard case .sessionProjectionSnapshot(let snapshot) = envelope.event else {
            Issue.record("Expected sessionProjectionSnapshot")
            return
        }
        #expect(snapshot.sessionId == "session-backtick-url")
        #expect(snapshot.projection.artifacts.count == 1)
        #expect(snapshot.projection.artifacts.first?.id == "artifact-preview")
    }

    @Test func dropsProjectionSnapshotsWhoseSessionCannotDecode() throws {
        let json = """
        {
          "id":"event-projection-undecodable",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-05-01T00:00:01.000Z",
          "type":"sessionProjectionSnapshot",
          "sessionId":"session-b",
          "epoch":"epoch-001",
          "revision":1,
          "complete":true,
          "omittedFields":[],
          "projection":{"id":"session-b","title":"B","status":42,"createdAt":"2026-05-01T00:00:00.000Z","updatedAt":"2026-05-01T00:00:01.000Z","logs":[],"tools":[],"artifacts":[],"changedFiles":[]}
        }
        """.data(using: .utf8)!

        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        // One poisoned record is isolated to its own session frame instead of
        // blanking the dock, so the app simply ignores the unknown event.
        #expect(envelope.event == .unknown(type: "sessionProjectionSnapshot"))
    }

    @Test func ignoresUnknownFutureFields() throws {
        let json = """
        {
          "id":"event-future-001",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-05-01T00:00:00.000Z",
          "type":"sessionProjectionTransaction",
          "sessionId":"session-001",
          "epoch":"epoch-001",
          "baseRevision":0,
          "revision":1,
          "mutations":[{"type":"logAppend","line":"hello"}],
          "futureField":{"nested":true}
        }
        """.data(using: .utf8)!

        let event = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .sessionProjectionTransaction(let transaction) = event.event else {
            Issue.record("Expected sessionProjectionTransaction")
            return
        }
        #expect(transaction.sessionId == "session-001")
        #expect(transaction.mutations == [.logAppend(line: "hello")])
    }

    @Test func decodesSessionReplyWritingUpdatedEvent() throws {
        let json = { (writing: String) in
            """
            {
              "id":"event-reply-writing",
              "protocolVersion":"2026-07-23",
              "timestamp":"2026-05-01T00:00:00.000Z",
              "type":"sessionReplyWritingUpdated",
              "sessionId":"session-001",
              "writing":\(writing)
            }
            """.data(using: .utf8)!
        }
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()

        #expect(try decoder.decode(PickyEventEnvelope.self, from: json("true")).event
            == .sessionReplyWritingUpdated(sessionId: "session-001", writing: true))
        #expect(try decoder.decode(PickyEventEnvelope.self, from: json("false")).event
            == .sessionReplyWritingUpdated(sessionId: "session-001", writing: false))
    }

    @Test func decodesSessionToolCallPreparingUpdatedEvent() throws {
        let json = """
        {
          "id":"event-tool-call-preparing",
          "protocolVersion":"2026-07-23",
          "timestamp":"2026-05-01T00:00:00.000Z",
          "type":"sessionToolCallPreparingUpdated",
          "sessionId":"session-001",
          "preparing":true
        }
        """.data(using: .utf8)!

        #expect(try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json).event
            == .sessionToolCallPreparingUpdated(sessionId: "session-001", preparing: true))
    }

    @Test func preservesUnknownEventTypeForLogging() throws {
        let json = """
        {
          "id":"event-future-002",
          "protocolVersion":"2026-07-23",
          "timestamp":"2026-05-01T00:00:00.000Z",
          "type":"newFutureEvent",
          "details":"kept recoverable"
        }
        """.data(using: .utf8)!

        let event = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        #expect(event.event == .unknown(type: "newFutureEvent"))
    }

    @Test func decodesExternalEntryAcceptedEvent() throws {
        let json = """
        {
          "id":"event-external-accepted-001",
          "protocolVersion":"2026-07-23",
          "timestamp":"2026-05-01T00:00:00.000Z",
          "type":"externalEntryAccepted",
          "commandId":"cli-1",
          "kind":"createPickle",
          "contextId":"context-cli-1",
          "sessionId":"session-cli-1"
        }
        """.data(using: .utf8)!

        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        #expect(envelope.event == .externalEntryAccepted(PickyExternalEntryAcceptedEvent(
            commandId: "cli-1",
            kind: .createPickle,
            contextId: "context-cli-1",
            sessionId: "session-cli-1"
        )))
    }

    @Test func encodesRouteTaskCommandWithContractVersion() throws {
        let context = PickyContextPacket(
            id: "context-test-001",
            source: "text",
            capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
            transcript: "Summarize",
            selectedText: nil,
            cwd: "/tmp/project",
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: []
        )
        let command = PickyCommandEnvelope(id: "cmd-test-001", type: .routeTask, context: context)
        let data = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
        let decoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: data)

        #expect(decoded.protocolVersion == pickyAgentProtocolVersion)
        #expect(decoded.type == .routeTask)
        #expect(decoded.context?.id == "context-test-001")
    }

    @Test func decodesDurableCompletionEnvelopeAndLegacyCompletionCommand() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let fixture = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "notify-main-of-pickle-completion.command.json"
        })
        let durable = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: fixture))
        let legacy = try decoder.decode(PickyCommandEnvelope.self, from: Data(#"{"id":"cmd-legacy","protocolVersion":"2026-08-25","type":"notifyMainOfPickleCompletion","sessionId":"session-legacy","prompt":"done"}"#.utf8))

        #expect(durable.completionId == "session-001:8")
        #expect(durable.title == "Investigate notification routing")
        #expect(durable.status == .completed)
        #expect(durable.summary == "Notification routing is complete.")
        #expect(durable.notifyMainOnCompletion == true)
        #expect(durable.notifyMacOSOnCompletion == true)
        #expect(legacy.completionId == nil)
        #expect(legacy.status == nil)
    }

    @Test func decodesRenameCommandsAndCallerContextFromDaemonFixtures() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let urls = try fixtureURLs(in: "contracts/protocol")
        func command(_ name: String) throws -> PickyCommandEnvelope {
            let url = try #require(urls.first { $0.lastPathComponent == name })
            return try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: url))
        }

        let validate = try command("validate-cli-caller.request.json")
        #expect(validate.type == .validateCliCaller)
        #expect(validate.callerContext == PickyCliCallerContext(
            bindingId: "binding-001",
            sessionId: "session-001",
            piSessionId: "pi-session-001",
            generation: 1
        ))

        let renameSession = try command("rename-session.request.json")
        #expect(renameSession.type == .renameSession)
        #expect(renameSession.sessionId == "session-001")
        #expect(renameSession.title == "Research results")
        // The app-owned live rename carries no identity of its own.
        #expect(renameSession.callerContext == nil)

        // CLI-originated commands reach the app only as bridge requests, but
        // they share the command table, so they must still decode here.
        let whoami = try command("whoami.request.json")
        #expect(whoami.type == .whoami)
        #expect(whoami.callerContext?.piSessionId == "pi-session-001")
        let renamePickle = try command("rename-pickle.request.json")
        #expect(renamePickle.type == .renamePickle)
        #expect(renamePickle.sessionId == "session-001")
        #expect(renamePickle.callerContext?.generation == 1)

        // Re-encoding must preserve every field the daemon validates.
        for envelope in [validate, renameSession, whoami, renamePickle] {
            #expect(try decoder.decode(PickyCommandEnvelope.self, from: JSONEncoder().encode(envelope)) == envelope)
        }
    }

    @Test func decodesOwnerCommittedRenameReply() throws {
        // The owning daemon answers a rename with the session it persisted,
        // correlated by command id. The app reports that instead of its own
        // cached title, so both the correlation and the committed revision
        // have to survive decoding.
        let json = #"""
        {"id":"event-rename","protocolVersion":"2026-08-25","timestamp":"2026-10-08T00:00:00.000Z","type":"pickleSessionUpdated","commandId":"cmd-rename-session","session":{"id":"session-001","revision":12,"title":"Research results","titleOrigin":"user","status":"completed","createdAt":"2026-10-08T00:00:00.000Z","updatedAt":"2026-10-08T00:00:01.000Z","logs":[],"tools":[],"artifacts":[],"changedFiles":[]}}
        """#
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
        guard case .pickleSessionUpdated(let commandId, let session, let revision) = envelope.event else {
            Issue.record("Expected a committed rename reply")
            return
        }
        #expect(commandId == "cmd-rename-session")
        #expect(session.title == "Research results")
        #expect(session.titleOrigin == "user")
        #expect(revision == 12)

        // An older daemon omits the revision; ordering then falls back to the
        // committed title alone instead of failing to decode.
        let withoutRevision = json.replacingOccurrences(of: "\"revision\":12,", with: "")
        let legacy = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(withoutRevision.utf8))
        guard case .pickleSessionUpdated(_, _, let legacyRevision) = legacy.event else {
            Issue.record("Expected a committed rename reply")
            return
        }
        #expect(legacyRevision == nil)
    }


    @Test func decodesUserTitleOriginOnSessionWire() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let json = #"{"id":"session-001","title":"Research results","titleOrigin":"user","status":"running","createdAt":"2026-10-08T00:00:00.000Z","updatedAt":"2026-10-08T00:00:00.000Z","logs":[],"tools":[],"artifacts":[],"changedFiles":[]}"#
        let session = try decoder.decode(PickyAgentSession.self, from: Data(json.utf8))
        #expect(session.titleOrigin == "user")
        // An older daemon simply omits the field; the title then still follows
        // Pi's automatic naming.
        let legacyJSON = #"{"id":"session-002","title":"Auto name","status":"running","createdAt":"2026-10-08T00:00:00.000Z","updatedAt":"2026-10-08T00:00:00.000Z","logs":[],"tools":[],"artifacts":[],"changedFiles":[]}"#
        #expect(try decoder.decode(PickyAgentSession.self, from: Data(legacyJSON.utf8)).titleOrigin == nil)
        #expect(try decoder.decode(PickyAgentSession.self, from: JSONEncoder.pickyAgentProtocolEncoder().encode(session)) == session)
    }

    /// The Host's macOS banner notice (agentd/src/host/completion-router.ts): the same file the TypeScript contract test pins.
    @Test func theHostsCompletionNoticeDecodesToTheCompletionItNames() throws {
        let url = try #require(try fixtureURLs(in: "contracts/pickle-completion").first {
            $0.lastPathComponent == "pickle-completion-notice.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: url))
        guard case .pickleCompletionNotice(let notice) = envelope.event else {
            Issue.record("Expected a completion notice")
            return
        }
        #expect(notice == PickyCompletionNotice(
            completionId: "session-001:8",
            sessionId: "session-001",
            title: "Review billing",
            status: .completed,
            summary: "The billing review is done."
        ))
    }

    @Test func encodesSetupPackageCommand() throws {
        let command = PickyCommandEnvelope(
            id: "cmd-package-setup",
            type: .setupPackage,
            source: "npm:@ryan_nookpi/pi-extension-cron"
        )

        let decoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickyCommandEnvelope.self,
            from: JSONEncoder.pickyAgentProtocolEncoder().encode(command)
        )

        #expect(decoded.type == .setupPackage)
        #expect(decoded.source == "npm:@ryan_nookpi/pi-extension-cron")
    }

    @Test func decodesSetupCompletionAndLegacyPackageCompletion() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let setupJSON = Data(#"{"id":"event-package-setup","protocolVersion":"2026-08-25","timestamp":"2026-08-25T00:00:00.000Z","type":"packageOperationCompleted","requestId":"cmd-package-setup","operation":"setup","source":"npm:@ryan_nookpi/pi-extension-cron","ok":false,"errorMessage":"LaunchAgent did not load","packageChanged":false}"#.utf8)
        let legacyJSON = Data(#"{"id":"event-package-install","protocolVersion":"2026-08-25","timestamp":"2026-08-25T00:00:00.000Z","type":"packageOperationCompleted","requestId":"cmd-package-install","operation":"install","source":"npm:@example/plugin","ok":true}"#.utf8)

        let setup = try decoder.decode(PickyEventEnvelope.self, from: setupJSON)
        let legacy = try decoder.decode(PickyEventEnvelope.self, from: legacyJSON)

        guard case .packageOperationCompleted(let setupResult) = setup.event,
              case .packageOperationCompleted(let legacyResult) = legacy.event else {
            Issue.record("Expected package completion events")
            return
        }
        #expect(setupResult.operation == .setup)
        #expect(setupResult.packageChanged == false)
        #expect(legacyResult.packageChanged == nil)
    }

    @Test func encodesArmedPickleVisualDslCapability() throws {
        let context = PickyContextPacket(
            id: "context-armed-pickle",
            source: "text-follow-up",
            capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
            transcript: "show this",
            selectedText: nil,
            cwd: "/tmp/project",
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: []
        )
        let command = PickyCommandEnvelope(
            id: "cmd-armed-pickle",
            type: .followUp,
            context: context,
            sessionId: "pickle-1",
            text: "show this",
            visualDslEnabled: true
        )
        let data = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
        let decoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: data)

        #expect(decoded.visualDslEnabled == true)
        #expect(decoded.context?.id == "context-armed-pickle")
    }

    @Test func encodesAutocompleteQueryAndApplyCommandsWithUTF16CursorMetadata() throws {
        let query = PickyCommandEnvelope(
            id: "cmd-autocomplete-query",
            type: .autocompleteQuery,
            sessionId: "session-1",
            generation: 3,
            lines: [">w"],
            cursorLine: 0,
            cursorCol: 2,
            draftRevision: 4,
            draftFingerprint: "draft-4"
        )
        let apply = PickyCommandEnvelope(
            id: "cmd-autocomplete-apply",
            type: .autocompleteApply,
            sessionId: "session-1",
            generation: 3,
            lines: [">w"],
            cursorLine: 0,
            cursorCol: 2,
            draftRevision: 4,
            draftFingerprint: "draft-4",
            item: PickyAutocompleteItem(value: ">worker", label: ">worker"),
            prefix: ">w"
        )
        let encoder = JSONEncoder.pickyAgentProtocolEncoder()
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()

        let decodedQuery = try decoder.decode(PickyCommandEnvelope.self, from: encoder.encode(query))
        let decodedApply = try decoder.decode(PickyCommandEnvelope.self, from: encoder.encode(apply))

        #expect(decodedQuery.cursorCol == 2)
        #expect(decodedQuery.draftFingerprint == "draft-4")
        #expect(decodedApply.item == .autocomplete(PickyAutocompleteItem(value: ">worker", label: ">worker")))
        #expect(decodedApply.prefix == ">w")
    }

    @Test func decodesAutocompleteSnapshots() throws {
        let data = try Data(contentsOf: try #require(fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "autocomplete-suggestions.event.json"
        }))
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)

        guard case .autocompleteSuggestionsSnapshot(let snapshot) = envelope.event else {
            Issue.record("Expected autocompleteSuggestionsSnapshot")
            return
        }
        #expect(snapshot.generation == 3)
        #expect(snapshot.prefix == ">w")
        #expect(snapshot.items == [PickyAutocompleteItem(
            value: ">worker",
            label: ">worker",
            description: "Delegate to worker"
        )])
    }

    @Test(arguments: [nil, false, true] as [Bool?])
    func decodesMainTurnSettledFixtureWithContextID(finalFlag: Bool?) throws {
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "main-turn-settled.event.json"
        })

        var wire = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        wire["isFinal"] = finalFlag
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: JSONSerialization.data(withJSONObject: wire))

        guard case .mainTurnSettled(let contextID, let isFinal) = envelope.event else {
            Issue.record("Expected mainTurnSettled event")
            return
        }
        #expect(contextID == "context-overlay-only-001")
        #expect(isFinal == (finalFlag == true))
    }

    @Test func encodesAndDecodesPickleCommand() throws {
        let command = PickyCommandEnvelope(id: "cmd-pickle", type: .createEmptyPickleSession)
        let data = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
        let encoded = String(data: data, encoding: .utf8)
        let decoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: data)

        #expect(encoded?.contains("\"type\":\"createEmptyPickleSession\"") == true)
        #expect(decoded.type == .createEmptyPickleSession)
        #expect(decoded.notifyMainOnCompletion == nil)

        let enabled = PickyCommandEnvelope(
            id: "cmd-handoff",
            type: .createPickleFromHandoff,
            context: PickyContextPacket(id: "context-handoff", source: "system", capturedAt: Date(), transcript: nil, selectedText: nil, cwd: nil, activeApp: nil, activeWindow: nil, browser: nil, screenshots: [], warnings: []),
            title: "Handoff",
            instructions: "Continue",
            notifyMainOnCompletion: true,
            notifyMacOSOnCompletion: true
        )
        let enabledData = try JSONEncoder.pickyAgentProtocolEncoder().encode(enabled)
        let enabledDecoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: enabledData)
        #expect(enabledDecoded.notifyMainOnCompletion == true)
        #expect(enabledDecoded.notifyMacOSOnCompletion == true)
    }

    @Test func decodesPayloadBackedSessionEvents() throws {
        let queueJSON = """
        {
          "id":"event-queue",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-07-19T00:00:00.000Z",
          "type":"sessionProjectionTransaction",
          "sessionId":"session-queue",
          "epoch":"epoch-001",
          "baseRevision":6,
          "revision":7,
          "mutations":[{
            "type":"queueSet",
            "queuedSteers":[{"id":"steer-1","text":"slow down","enqueuedAt":"2026-07-19T00:00:00.000Z"}],
            "queuedFollowUps":[{"id":"follow-1","text":"then report","enqueuedAt":"2026-07-19T00:00:01.000Z"}],
            "scheduledMessages":[],
            "steeringMode":"one-at-a-time",
            "followUpMode":"all"
          }]
        }
        """.data(using: .utf8)!
        let terminalJSON = """
        {
          "id":"event-terminal-sync",
          "protocolVersion":"2026-07-23",
          "timestamp":"2026-07-19T00:00:00.000Z",
          "type":"terminalSessionSyncOutcome",
          "sessionId":"session-terminal",
          "baselineFound":true,
          "importedMessageCount":2,
          "activeLastMessageId":"message-last",
          "baselinePiMessageId":"pi-baseline"
        }
        """.data(using: .utf8)!

        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let queue = try decoder.decode(PickyEventEnvelope.self, from: queueJSON)
        let terminal = try decoder.decode(PickyEventEnvelope.self, from: terminalJSON)

        if case .sessionProjectionTransaction(let transaction) = queue.event,
           case .queueSet(let steering, let followUp, _, _, let steeringMode, let followUpMode) = transaction.mutations.first {
            #expect(transaction.sessionId == "session-queue")
            #expect(steering.map(\.text) == ["slow down"])
            #expect(followUp.map(\.text) == ["then report"])
            #expect(steeringMode == .oneAtATime)
            #expect(followUpMode == .all)
            #expect(transaction.revision == 7)
        } else {
            Issue.record("Expected a queueSet projection mutation")
        }
        #expect(terminal.event == .terminalSessionSyncOutcome(PickyTerminalSessionSyncOutcome(
            sessionId: "session-terminal",
            baselineFound: true,
            importedMessageCount: 2,
            activeLastMessageId: "message-last",
            baselinePiMessageId: "pi-baseline"
        )))
    }

    @Test func decodesTodoStateFromProjectionFixture() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-todo-set.event.json"
        })

        let envelope = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))

        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .todoSet(let decodedTodoState) = transaction.mutations.first else {
            Issue.record("Expected a todoSet projection mutation")
            return
        }
        let todoState = try #require(decodedTodoState)
        #expect(todoState.completedCount == 1)
        #expect(todoState.tasks.count == 2)
        #expect(todoState.tasks[1].status == .inProgress)
        #expect(todoState.tasks[1].activeForm == "Implementing HUD projection")
        #expect(todoState.tasks[1].notes == "Keep the overlay read-only")
    }

    @Test func decodesSlimTodoStateUpdatesIncludingClear() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let updateJSON = """
        {
          "id":"event-session-todo-update",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-07-14T01:00:00.000Z",
          "type":"sessionProjectionTransaction",
          "sessionId":"session-001",
          "epoch":"epoch-001",
          "baseRevision":8,
          "revision":9,
          "mutations":[{"type":"todoSet","todoState":{"tasks":[{"id":"todo-1","content":"Implement HUD","status":"in_progress","activeForm":"Implementing HUD"}],"updatedAt":"2026-07-14T01:00:00.000Z"}}]
        }
        """.data(using: .utf8)!
        let clearJSON = """
        {
          "id":"event-session-todo-clear",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-07-14T01:01:00.000Z",
          "type":"sessionProjectionTransaction",
          "sessionId":"session-001",
          "epoch":"epoch-001",
          "baseRevision":9,
          "revision":10,
          "mutations":[{"type":"todoSet","todoState":null}]
        }
        """.data(using: .utf8)!

        let update = try decoder.decode(PickyEventEnvelope.self, from: updateJSON)
        let clear = try decoder.decode(PickyEventEnvelope.self, from: clearJSON)

        guard case .sessionProjectionTransaction(let updateTransaction) = update.event,
              case .todoSet(let todoState) = updateTransaction.mutations.first else {
            Issue.record("Expected a todoSet projection mutation")
            return
        }
        #expect(updateTransaction.sessionId == "session-001")
        #expect(todoState?.tasks.first?.activeForm == "Implementing HUD")
        #expect(updateTransaction.revision == 9)

        guard case .sessionProjectionTransaction(let clearTransaction) = clear.event else {
            Issue.record("Expected sessionProjectionTransaction")
            return
        }
        #expect(clearTransaction.mutations == [.todoSet(nil)])
        #expect(clearTransaction.revision == 10)
    }

    @Test func decodesQuickReplyEvent() throws {
        let json = """
        {
          "id":"event-quick-001",
          "protocolVersion":"2026-07-23",
          "timestamp":"2026-05-01T00:00:00.000Z",
          "type":"quickReply",
          "contextId":"context-1",
          "text":"바로 답변"
        }
        """.data(using: .utf8)!

        let event = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        #expect(event.event == .quickReply(PickyQuickReplyEvent(contextId: "context-1", text: "바로 답변")))
    }

    @Test func decodesQuickReplyMetadataEvent() throws {
        let json = """
        {
          "id":"event-quick-002",
          "protocolVersion":"2026-07-23",
          "timestamp":"2026-05-01T00:00:00.000Z",
          "type":"quickReply",
          "contextId":"session-1",
          "text":"완료했어요",
          "originSource":"voiceFollowUp",
          "replyKind":"pickleCompletion",
          "sessionId":"session-1"
        }
        """.data(using: .utf8)!

        let event = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        #expect(event.event == .quickReply(PickyQuickReplyEvent(
            contextId: "session-1",
            text: "완료했어요",
            originSource: .voiceFollowUp,
            replyKind: .pickleCompletion,
            sessionId: "session-1"
        )))
    }

    @Test func decodesInvalidQuickReplyMetadataSafely() throws {
        let json = """
        {
          "id":"event-quick-003",
          "protocolVersion":"2026-07-23",
          "timestamp":"2026-05-01T00:00:00.000Z",
          "type":"quickReply",
          "contextId":"context-1",
          "text":"바로 답변",
          "originSource":"voice-follow-up",
          "replyKind":"pickle-completion",
          "inputId":"not-a-uuid"
        }
        """.data(using: .utf8)!

        let event = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        #expect(event.event == .quickReply(PickyQuickReplyEvent(
            contextId: "context-1",
            text: "바로 답변",
            originSource: .voiceFollowUp,
            replyKind: .pickleCompletion,
            inputId: nil
        )))
    }

    @Test func decodesProgressiveVisualNarrationSegmentFixtures() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let fixtures = try fixtureURLs(in: "contracts/protocol")
        let preparedURL = try #require(fixtures.first { $0.lastPathComponent == "main-visual-narration-segment-prepared.event.json" })
        let sentenceURL = try #require(fixtures.first { $0.lastPathComponent == "main-visual-narration-segment-sentence.event.json" })
        let committedURL = try #require(fixtures.first { $0.lastPathComponent == "main-visual-narration-segment-committed.event.json" })

        let prepared = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: preparedURL))
        let sentence = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: sentenceURL))
        let committed = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: committedURL))

        guard case .mainVisualNarrationSegmentPrepared(let preparedEvent) = prepared.event else {
            Issue.record("Expected prepared visual narration segment")
            return
        }
        #expect(preparedEvent.identity.contextId == "context-visual-001")
        #expect(preparedEvent.identity.contextGeneration == 3)
        #expect(preparedEvent.identity.turnToken == "main-turn-7")
        #expect(preparedEvent.identity.segmentId == "segment-001")
        #expect(preparedEvent.identity.ordinal == 0)
        guard case .annotations(let request) = preparedEvent.visual else {
            Issue.record("Expected prepared annotation visual")
            return
        }
        #expect(request.annotations.first?.label == "첫 영역")

        #expect(sentence.event == .mainVisualNarrationSegmentSentence(
            PickyVisualNarrationSegmentSentenceEvent(
                identity: preparedEvent.identity,
                index: 0,
                text: "첫 문장입니다.",
                originSource: .voice,
                replyKind: .main,
                sessionId: nil
            )
        ))
        #expect(committed.event == .mainVisualNarrationSegmentCommitted(
            PickyVisualNarrationSegmentCommittedEvent(
                identity: preparedEvent.identity,
                text: "첫 문장입니다. 둘째 문장입니다.",
                sentenceCount: 2,
                originSource: .voice,
                replyKind: .main,
                sessionId: nil
            )
        ))
    }

    @Test func decodesMainAgentMessagesEvents() throws {
        let snapshotJSON = """
        {
          "id":"event-main-messages-001",
          "protocolVersion":"2026-07-23",
          "timestamp":"2026-05-01T00:00:00.000Z",
          "type":"mainMessagesSnapshot",
          "messages":[{"role":"user","text":"안녕","createdAt":"2026-05-01T00:00:00.000Z"}]
        }
        """.data(using: .utf8)!
        let appendedJSON = """
        {
          "id":"event-main-message-001",
          "protocolVersion":"2026-07-23",
          "timestamp":"2026-05-01T00:00:01.000Z",
          "type":"mainMessageAppended",
          "message":{"role":"assistant","text":"바로 답변","createdAt":"2026-05-01T00:00:01.000Z"}
        }
        """.data(using: .utf8)!

        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: snapshotJSON)
        let appended = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: appendedJSON)

        guard case .mainMessagesSnapshot(let messages) = snapshot.event else {
            Issue.record("Expected main messages snapshot")
            return
        }
        guard case .mainMessageAppended(let message) = appended.event else {
            Issue.record("Expected appended main message")
            return
        }
        #expect(messages.first?.role == .user)
        #expect(messages.first?.text == "안녕")
        #expect(message.role == .assistant)
        #expect(message.text == "바로 답변")
    }

    @Test func decodesNotifySessionMessageSeverity() throws {
        let json = """
        {
          "id":"event-notify-message",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-05-05T00:00:00.000Z",
          "type":"sessionProjectionTransaction",
          "sessionId":"session-1",
          "epoch":"epoch-001",
          "baseRevision":2,
          "revision":3,
          "mutations":[{"type":"messageAppend","message":{
            "id":"notify-1",
            "kind":"system",
            "createdAt":"2026-05-05T00:00:00.000Z",
            "text":"Extension warning",
            "notifyType":"warning"
          }}]
        }
        """.data(using: .utf8)!

        let event = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .sessionProjectionTransaction(let transaction) = event.event,
              case .messageAppend(let message) = transaction.mutations.first else {
            Issue.record("Expected a messageAppend projection mutation")
            return
        }
        #expect(message.notifyType == .warning)
    }

    @Test func decodesAskUserQuestionFormEvent() throws {
        let fixture = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "extension-ui-form-request.event.json" })
        let event = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: try Data(contentsOf: fixture))

        guard case .extensionUiRequest(let request) = event.event else {
            Issue.record("Expected extension UI request")
            return
        }
        #expect(request.method == "askUserQuestion")
        #expect(request.title == "메모리 저장 확인")
        #expect(request.description == "저장할 항목과 범위를 선택하세요.")
        #expect(request.questions?.map(\.type) == [.radio, .checkbox, .text])
        #expect(request.questions?.first?.options?.last?.description == "현재 프로젝트에만 적용")
        #expect(request.questions?[1].defaultValue == .array([.string("rule")]))
    }

    @Test func decodesGmailConfirmationPresentation() throws {
        let fixture = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "extension-ui-gmail-confirm-request.event.json" })
        let event = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: try Data(contentsOf: fixture))

        guard case .extensionUiRequest(let request) = event.event else {
            Issue.record("Expected extension UI request")
            return
        }
        #expect(request.presentation?.code == .connectorGmailCreateDraft)
        #expect(request.presentation?.params?.to == "kim@example.com")
        #expect(request.presentation?.params?.subject == "Lunch")
        #expect(request.questions?.first?.options?.map(\.value) == ["allow", "deny"])
    }

    @Test func ignoresRetiredPointerRadiusField() throws {
        let legacy = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickyEventEnvelope.self,
            from: pointerOverlayEventData(extraRequestField: #""r":24,"#)
        )
        let current = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickyEventEnvelope.self,
            from: pointerOverlayEventData()
        )

        #expect(legacy == current)
    }

    @Test func treatsOmittedAndFalseAnnotationSpotlightAsEquivalentVisualDefaults() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let omitted = try annotationOverlayRequest(
            from: decoder,
            annotation: #"{"id":"annotation-1","shape":"rect","x":10,"y":20,"w":30,"h":40}"#
        )
        let explicitFalse = try annotationOverlayRequest(
            from: decoder,
            annotation: #"{"id":"annotation-1","shape":"rect","x":10,"y":20,"w":30,"h":40,"spotlight":false}"#
        )
        let omittedAnnotation = try #require(omitted.annotations.first)
        let explicitFalseAnnotation = try #require(explicitFalse.annotations.first)

        #expect(omittedAnnotation.spotlight == nil)
        #expect(explicitFalseAnnotation.spotlight == false)
        #expect((omittedAnnotation.spotlight ?? false) == (explicitFalseAnnotation.spotlight ?? false))
    }

    @Test func decodesRectTranslationWithParagraphsLabelAndSpotlight() throws {
        let request = try annotationOverlayRequest(
            from: JSONDecoder.pickyAgentProtocolDecoder(),
            annotation: #"{"id":"translation","shape":"rect","x":10,"y":20,"w":300,"h":80,"text":"First paragraph.\n\nSecond paragraph.","label":"Source","spotlight":true}"#
        )
        let annotation = try #require(request.annotations.first)
        #expect(annotation.shape == .rect)
        #expect(annotation.text == "First paragraph.\n\nSecond paragraph.")
        #expect(annotation.label == "Source")
        #expect(annotation.spotlight == true)
        let roundTripped = try JSONDecoder().decode(PickyAnnotationOverlayRequest.self, from: JSONEncoder().encode(request))
        #expect(roundTripped == request)
    }

    @Test func decodesRectInPlaceTranslationAlongsideNote() throws {
        let request = try annotationOverlayRequest(
            from: JSONDecoder.pickyAgentProtocolDecoder(),
            annotation: #"{"id":"replace","shape":"rect","x":10,"y":20,"w":96,"h":28,"replaceText":"시작하기","text":"가입 버튼"}"#
        )
        let annotation = try #require(request.annotations.first)
        #expect(annotation.replaceText == "시작하기")
        #expect(annotation.text == "가입 버튼")
        let roundTripped = try JSONDecoder().decode(PickyAnnotationOverlayRequest.self, from: JSONEncoder().encode(request))
        #expect(roundTripped == request)
    }

    @Test func decodesStructuredPATHCommands() throws {
        let request = try annotationOverlayRequest(
            from: JSONDecoder.pickyAgentProtocolDecoder(),
            annotation: #"{"id":"annotation-path","shape":"path","commands":[{"type":"move","x":10,"y":20},{"type":"cubic","c1x":30,"c1y":40,"c2x":50,"c2y":60,"x":70,"y":80}],"label":"Trend"}"#
        )
        let annotation = try #require(request.annotations.first)

        #expect(annotation.shape == .path)
        #expect(annotation.commands == [
            PickyAnnotationPathCommand(type: .move, x: 10, y: 20),
            PickyAnnotationPathCommand(type: .cubic, x: 70, y: 80, c1x: 30, c1y: 40, c2x: 50, c2y: 60),
        ])
        #expect(annotation.label == "Trend")
    }

    @Test func ignoresRetiredAnnotationTTLField() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let legacy = try annotationOverlayRequest(
            from: decoder,
            annotation: #"{"id":"annotation-1","shape":"rect","x":10,"y":20,"w":30,"h":40,"ttlMs":5000}"#
        )
        let current = try annotationOverlayRequest(
            from: decoder,
            annotation: #"{"id":"annotation-1","shape":"rect","x":10,"y":20,"w":30,"h":40}"#
        )

        #expect(legacy == current)
    }

    @Test func rejectsRetiredAnnotationCircleAndTextShapes() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()

        for shape in ["circle", "text"] {
            #expect(throws: DecodingError.self) {
                _ = try decoder.decode(
                    PickyEventEnvelope.self,
                    from: annotationOverlayEventData(
                        annotation: #"{"id":"annotation-\#(shape)","shape":"\#(shape)","x":10,"y":20,"w":30,"h":40}"#
                    )
                )
            }
        }

        // The same annotation with a current shape decodes, so the rejection above comes from the shape alone.
        let target = try annotationOverlayRequest(
            from: decoder,
            annotation: #"{"id":"annotation-target","shape":"target","x":10,"y":20,"w":30,"h":40}"#
        )
        #expect(target.annotations.first?.shape == .target)
    }

    @Test func decodesSessionWithoutNewFields() throws {
        let json = """
        {
          "id":"event-legacy-session",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-05-05T00:00:00.000Z",
          "type":"sessionProjectionSnapshot",
          "sessionId":"session-legacy",
          "epoch":"epoch-001",
          "revision":1,
          "complete":true,
          "omittedFields":[],
          "projection":{
            "id":"session-legacy",
            "title":"Legacy session",
            "status":"running",
            "createdAt":"2026-05-05T00:00:00.000Z",
            "updatedAt":"2026-05-05T00:00:01.000Z",
            "logs":[],
            "tools":[],
            "artifacts":[],
            "changedFiles":[]
          }
        }
        """.data(using: .utf8)!

        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .sessionProjectionSnapshot(let snapshot) = envelope.event else {
            Issue.record("Expected sessionProjectionSnapshot")
            return
        }
        let session = snapshot.projection
        #expect(session.messages.isEmpty)
        #expect(session.queuedSteers.isEmpty)
        #expect(session.queuedFollowUps.isEmpty)
        #expect(session.steeringMode == .oneAtATime)
        #expect(session.followUpMode == .oneAtATime)
        #expect(session.activitySummary == .zero)
        #expect(session.todoState == nil)
        #expect(session.piSessionFilePath == nil)
    }

    @Test func decodesExplicitPiSessionFilePath() throws {
        let json = """
        {
          "id":"event-session-file",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-05-05T00:00:00.000Z",
          "type":"sessionProjectionSnapshot",
          "sessionId":"session-with-file",
          "epoch":"epoch-001",
          "revision":1,
          "complete":true,
          "omittedFields":[],
          "projection":{
            "id":"session-with-file",
            "title":"Session with file",
            "status":"running",
            "createdAt":"2026-05-05T00:00:00.000Z",
            "updatedAt":"2026-05-05T00:00:01.000Z",
            "piSessionFilePath":"/tmp/explicit-pi-session.jsonl",
            "logs":[],
            "tools":[],
            "artifacts":[],
            "changedFiles":[]
          }
        }
        """.data(using: .utf8)!

        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .sessionProjectionSnapshot(let snapshot) = envelope.event else {
            Issue.record("Expected sessionProjectionSnapshot")
            return
        }
        #expect(snapshot.projection.piSessionFilePath == "/tmp/explicit-pi-session.jsonl")
    }

    @Test func decodesSessionMessageAppendedEvent() throws {
        let json = """
        {
          "id":"event-message-appended",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-05-05T00:00:00.000Z",
          "type":"sessionProjectionTransaction",
          "sessionId":"session-001",
          "epoch":"epoch-001",
          "baseRevision":6,
          "revision":7,
          "mutations":[{"type":"messageAppend","message":{
            "id":"message-001",
            "kind":"agent_text",
            "createdAt":"2026-05-05T00:00:00.000Z",
            "originatedBy":"main_agent",
            "text":"Done",
            "assistantRun":{"model":"openai-codex/gpt-5.6","thinkingLevel":"max"}
          }}]
        }
        """.data(using: .utf8)!

        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .messageAppend(let message) = transaction.mutations.first else {
            Issue.record("Expected a messageAppend projection mutation")
            return
        }
        let seq = transaction.revision
        #expect(transaction.sessionId == "session-001")
        #expect(message.id == "message-001")
        #expect(message.kind == .agentText)
        #expect(message.originatedBy == .mainAgent)
        #expect(message.text == "Done")
        #expect(message.assistantRun?.displayText == "gpt-5.6 max")
        #expect(seq == 7)
    }

    @Test func decodesLegacyActivitySummaryWithoutTodoOrSubagentCounts() throws {
        let legacy = try JSONDecoder().decode(
            PickyActivitySummary.self,
            from: Data(#"{"read":1,"bash":2,"edit":3,"write":4,"thinking":5,"other":6}"#.utf8)
        )

        #expect(legacy == PickyActivitySummary(
            edit: 3,
            bash: 2,
            thinking: 5,
            other: 6,
            read: 1,
            write: 4
        ))
        #expect(legacy.todo == 0)
        #expect(legacy.subagent == 0)
    }

    @Test func decodesAgentActivitySessionMessage() throws {
        let json = """
        {
          "id":"event-activity-message",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-05-05T00:00:00.000Z",
          "type":"sessionProjectionTransaction",
          "sessionId":"session-001",
          "epoch":"epoch-001",
          "baseRevision":7,
          "revision":8,
          "mutations":[{"type":"messageAppend","message":{
            "id":"message-activity-001",
            "kind":"agent_activity",
            "createdAt":"2026-05-05T00:00:00.000Z",
            "activitySnapshot":{"edit":1,"bash":2,"thinking":3,"other":4,"todo":5,"subagent":6}
          }}]
        }
        """.data(using: .utf8)!

        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .messageAppend(let message) = transaction.mutations.first else {
            Issue.record("Expected a messageAppend projection mutation")
            return
        }
        let seq = transaction.revision
        #expect(message.kind == .agentActivity)
        #expect(message.activitySnapshot == PickyActivitySummary(
            edit: 1,
            bash: 2,
            thinking: 3,
            other: 4,
            todo: 5,
            subagent: 6
        ))
        #expect(seq == 8)
    }

    @Test func decodesQueueMutationWithoutScheduledMessages() throws {
        let json = """
        {
          "id":"event-queue-updated",
          "protocolVersion":"2026-08-25",
          "timestamp":"2026-05-05T00:00:00.000Z",
          "type":"sessionProjectionTransaction",
          "sessionId":"session-001",
          "epoch":"epoch-001",
          "baseRevision":7,
          "revision":8,
          "mutations":[{
            "type":"queueSet",
            "queuedSteers":[{"text":"steer","enqueuedAt":"2026-05-05T00:00:00.000Z"}],
            "queuedFollowUps":[],
            "steeringMode":"one-at-a-time",
            "followUpMode":"one-at-a-time"
          }]
        }
        """.data(using: .utf8)!

        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: json)
        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .queueSet(let steering, let followUp, let scheduled, let held, let steeringMode, let followUpMode) = transaction.mutations.first else {
            Issue.record("Expected a queueSet projection mutation")
            return
        }
        #expect(transaction.sessionId == "session-001")
        #expect(steering.map(\.text) == ["steer"])
        #expect(steering.first?.attachedImagesCount == nil)
        #expect(followUp.isEmpty)
        #expect(steeringMode == .oneAtATime)
        #expect(followUpMode == .oneAtATime)
        // A daemon without delayed-action projection omits the field entirely, and one from before held inputs omits those.
        #expect(scheduled.isEmpty)
        #expect(held.isEmpty)
        #expect(transaction.revision == 8)
    }

    @Test func decodesQueuedDisplayTextAndAttachedImageCountFromFixture() throws {
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-transaction.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickyEventEnvelope.self,
            from: Data(contentsOf: fixture)
        )

        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .queueSet(let steering, let followUp, _, let held, _, _) = transaction.mutations.first(where: { if case .queueSet = $0 { return true } else { return false } }) else {
            Issue.record("Expected a queueSet projection mutation")
            return
        }
        #expect(steering.map(\.attachedImagesCount) == [2])
        #expect(followUp.map(\.attachedImagesCount) == [nil])
        // The envelope stays in `text` for runtime matching while the app shows the
        // instruction agentd resolved; an entry without `displayText` falls back to `text`.
        #expect(steering.map(\.userFacingText) == ["Prioritize tests"])
        #expect(steering.first?.text.hasPrefix("# Picky steering message") == true)
        #expect(followUp.map(\.displayText) == [nil])
        #expect(followUp.map(\.userFacingText) == ["Summarize after completion"])
        #expect(held.map(\.id) == ["held-1"])
        #expect(held.map(\.kind) == [.steering])
        #expect(held.map(\.attachedImagesCount) == [1])
        // The screenshots a waiting entry will send ride along for its row; an entry from before that field has none.
        #expect(steering.map { $0.screenContext?.screenshots.map(\.path) } == [["/tmp/picky-queued-1.jpg", "/tmp/picky-queued-2.jpg"]])
        #expect(followUp.map(\.screenContext) == [nil])
        #expect(held.map { $0.screenContext?.screenshots.map(\.path) } == [["/tmp/picky-shot-1.jpg"]])
    }

    @Test func encodesClearQueueCommand() throws {
        let command = PickyCommandEnvelope(id: "cmd-clear", type: .clearQueue, sessionId: "session-001", kind: .all)
        let data = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
        let decoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: data)

        #expect(decoded.protocolVersion == pickyAgentProtocolVersion)
        #expect(decoded.type == .clearQueue)
        #expect(decoded.sessionId == "session-001")
        #expect(decoded.kind == .all)
    }

    @Test func encodesProjectionSnapshotRecoveryCommand() throws {
        let command = PickyCommandEnvelope(
            id: "cmd-projection-recovery",
            type: .getSessionProjectionSnapshot,
            sessionId: "session-001",
            requestId: "recovery-001"
        )

        let decoded = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickyCommandEnvelope.self,
            from: JSONEncoder.pickyAgentProtocolEncoder().encode(command)
        )
        #expect(decoded.type == .getSessionProjectionSnapshot)
        #expect(decoded.sessionId == "session-001")
        #expect(decoded.requestId == "recovery-001")
        #expect(decoded.protocolVersion == pickyAgentProtocolVersion)
    }

    @Test func decodesProjectionMetaPatchWithAbsentNullAndValueUpdates() throws {
        let patch = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickySessionMetaPatch.self,
            from: Data(#"{"title":"Renamed Pickle","cwd":null,"messageJournalAvailable":true}"#.utf8)
        )

        #expect(patch.id == .unchanged)
        #expect(patch.title == .set("Renamed Pickle"))
        #expect(patch.cwd == .clear)
        #expect(patch.messageJournalAvailable == .set(true))
        #expect(patch.archived == .unchanged)
        #expect(throws: DecodingError.self) {
            _ = try JSONDecoder.pickyAgentProtocolDecoder().decode(
                PickySessionMetaPatch.self,
                from: Data(#"{"id":null}"#.utf8)
            )
        }
    }

    @Test func decodesLastRequestClearFixtureAsExplicitClear() throws {
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "session-projection-last-request-clear.event.json"
        })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder()
            .decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))
        guard case .sessionProjectionTransaction(let transaction) = envelope.event,
              case .metaPatch(let patch) = transaction.mutations.first else {
            Issue.record("Expected lastRequest meta patch")
            return
        }
        #expect(patch.lastRequest == .clear)
        #expect(patch.title == .unchanged)
    }

    @Test func decodesProjectionFixturesIntoNamedDormantEvents() throws {
        let fixtures = try fixtureURLs(in: "contracts/protocol")
        let transactionFixture = try #require(fixtures.first { $0.lastPathComponent == "session-projection-transaction.event.json" })
        let snapshotFixture = try #require(fixtures.first { $0.lastPathComponent == "session-projection-snapshot.event.json" })
        let completionFixture = try #require(fixtures.first { $0.lastPathComponent == "session-projection-bootstrap-complete.event.json" })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()

        let transaction = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: transactionFixture))
        let snapshot = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: snapshotFixture))
        let completion = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: completionFixture))

        guard case .sessionProjectionTransaction(let value) = transaction.event else {
            Issue.record("Expected sessionProjectionTransaction")
            return
        }
        #expect(value.sessionId == "session-001")
        #expect(value.epoch == "epoch-001")
        #expect(value.baseRevision == 4)
        #expect(value.revision == 5)
        #expect(value.mutations.map(\.type) == ["metaPatch", "logsSet", "toolsSet", "artifactsSet", "finalAnswerSet", "queueSet"])

        guard case .sessionProjectionSnapshot(let value) = snapshot.event else {
            Issue.record("Expected sessionProjectionSnapshot")
            return
        }
        #expect(value.requestId == "snapshot-001")
        #expect(value.complete == false)
        #expect(value.omittedFields == ["messages", "logs"])
        #expect(value.projection.id == "session-001")

        guard case .sessionProjectionBootstrapComplete(let value) = completion.event else {
            Issue.record("Expected sessionProjectionBootstrapComplete")
            return
        }
        #expect(value.epoch == "epoch-001")
        #expect(value.bootstrapId == "register-capabilities-command-001")
        #expect(value.sessionIds == ["session-001", "session-002"])
        #expect(value.partial == false)

        let partialFixture = try #require(fixtures.first { $0.lastPathComponent == "session-projection-bootstrap-complete-partial.event.json" })
        let partialCompletion = try decoder.decode(PickyEventEnvelope.self, from: Data(contentsOf: partialFixture))
        guard case .sessionProjectionBootstrapComplete(let partialValue) = partialCompletion.event else {
            Issue.record("Expected partial sessionProjectionBootstrapComplete")
            return
        }
        #expect(partialValue.partial == true)
        #expect(partialValue.sessionIds == ["session-001"])
    }

    @Test func rejectsInvalidProjectionBootstrapCompletionAsUnknown() throws {
        let invalidPayloads = [
            #"{"id":"invalid-completion","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionBootstrapComplete","epoch":"","bootstrapId":"register-1","sessionIds":[]}"#,
            #"{"id":"invalid-completion","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionBootstrapComplete","epoch":"epoch-1","bootstrapId":"","sessionIds":[]}"#,
            #"{"id":"invalid-completion","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionBootstrapComplete","epoch":"epoch-1","bootstrapId":"register-1","sessionIds":[""]}"#,
            #"{"id":"invalid-completion","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionBootstrapComplete","epoch":"epoch-1","bootstrapId":"register-1","sessionIds":["duplicate","duplicate"]}"#,
        ]
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        for payload in invalidPayloads {
            #expect(try decoder.decode(PickyEventEnvelope.self, from: Data(payload.utf8)).event == .unknown(type: "sessionProjectionBootstrapComplete"))
        }
    }

    @Test func decodesEveryProjectionMutationVariant() throws {
        let mutations = [
            #"{"type":"metaPatch","patch":{"title":"Updated"}}"#,
            #"{"type":"messageAppend","message":{"id":"message-001","kind":"agent_text","createdAt":"2026-08-24T00:00:00.000Z","text":"Answer"}}"#,
            #"{"type":"messageReplace","messageId":"message-001","message":{"id":"message-001","kind":"agent_text","createdAt":"2026-08-24T00:00:00.000Z","text":"Updated answer"}}"#,
            #"{"type":"messageRemove","messageId":"message-001"}"#,
            #"{"type":"messagesImport","messages":[]}"#,
            #"{"type":"logAppend","line":"completed"}"#,
            #"{"type":"logsSet","logs":[]}"#,
            #"{"type":"toolUpsert","tool":{"toolCallId":"tool-001","name":"read","status":"succeeded"}}"#,
            #"{"type":"toolsSet","tools":[]}"#,
            #"{"type":"todoSet","todoState":null}"#,
            #"{"type":"subagentRunsSet","runs":[]}"#,
            #"{"type":"asyncTaskDetailSet","detail":null}"#,
            #"{"type":"asyncControlSet","control":null}"#,
            #"{"type":"artifactUpsert","artifact":{"id":"artifact-001","kind":"report","title":"Report","updatedAt":"2026-08-24T00:00:00.000Z"}}"#,
            #"{"type":"artifactsSet","artifacts":[]}"#,
            #"{"type":"changedFilesSet","changedFiles":[]}"#,
            #"{"type":"queueSet","queuedSteers":[],"queuedFollowUps":[],"steeringMode":"one-at-a-time","followUpMode":"one-at-a-time"}"#,
            #"{"type":"activitySet","activitySummary":{"read":0,"bash":0,"edit":0,"write":0,"thinking":0,"other":0}}"#,
            #"{"type":"finalAnswerSet","finalAnswer":null}"#,
            #"{"type":"extensionUiRequestSet","request":null}"#,
        ]

        let decoded = try mutations.map {
            try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionMutation.self, from: Data($0.utf8))
        }
        #expect(decoded.map(\.type) == [
            "metaPatch", "messageAppend", "messageReplace", "messageRemove", "messagesImport",
            "logAppend", "logsSet", "toolUpsert", "toolsSet", "todoSet", "subagentRunsSet",
            "asyncTaskDetailSet", "asyncControlSet", "artifactUpsert", "artifactsSet", "changedFilesSet", "queueSet", "activitySet",
            "finalAnswerSet", "extensionUiRequestSet",
        ])
        #expect(throws: DecodingError.self) {
            _ = try JSONDecoder.pickyAgentProtocolDecoder().decode(
                PickySessionProjectionMutation.self,
                from: Data(#"{"type":"messageReplace","messageId":"original","message":{"id":"replacement","kind":"agent_text","createdAt":"2026-08-24T00:00:00.000Z"}}"#.utf8)
            )
        }
        #expect(throws: DecodingError.self) {
            _ = try JSONDecoder.pickyAgentProtocolDecoder().decode(
                PickySessionProjectionMutation.self,
                from: Data(#"{"type":"finalAnswerSet"}"#.utf8)
            )
        }
    }

    @Test func rejectsInvalidProjectionEventsAsUnknown() throws {
        let invalidTransactions = [
            #"{"id":"invalid-revision","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionTransaction","sessionId":"session-001","epoch":"epoch-001","baseRevision":5,"revision":5,"mutations":[{"type":"metaPatch","patch":{}}]}"#,
            #"{"id":"invalid-mutation","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionTransaction","sessionId":"session-001","epoch":"epoch-001","baseRevision":4,"revision":5,"mutations":[{"type":"unknown"}]}"#,
            #"{"id":"invalid-meta-patch-key","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionTransaction","sessionId":"session-001","epoch":"epoch-001","baseRevision":4,"revision":5,"mutations":[{"type":"metaPatch","patch":{"statuz":"completed"}}]}"#,
            #"{"id":"invalid-extension-session","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionTransaction","sessionId":"session-001","epoch":"epoch-001","baseRevision":4,"revision":5,"mutations":[{"type":"extensionUiRequestSet","request":{"id":"request-001","sessionId":"other-session","method":"confirm","createdAt":"2026-08-24T00:00:00.000Z"}}]}"#,
        ]
        let invalidSnapshots = [
            #"{"id":"invalid-complete","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionSnapshot","sessionId":"session-001","epoch":"epoch-001","revision":5,"complete":true,"omittedFields":["messages"],"projection":{"id":"session-001","title":"Projection","status":"running","createdAt":"2026-08-24T00:00:00.000Z","updatedAt":"2026-08-24T00:00:00.000Z"}}"#,
            #"{"id":"invalid-field","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionSnapshot","sessionId":"session-001","epoch":"epoch-001","revision":5,"complete":false,"omittedFields":["notAStoredSessionField"],"projection":{"id":"session-001","title":"Projection","status":"running","createdAt":"2026-08-24T00:00:00.000Z","updatedAt":"2026-08-24T00:00:00.000Z"}}"#,
            #"{"id":"invalid-duplicate","protocolVersion":"2026-08-25","timestamp":"2026-08-24T00:00:00.000Z","type":"sessionProjectionSnapshot","sessionId":"session-001","epoch":"epoch-001","revision":5,"complete":false,"omittedFields":["messages","messages"],"projection":{"id":"session-001","title":"Projection","status":"running","createdAt":"2026-08-24T00:00:00.000Z","updatedAt":"2026-08-24T00:00:00.000Z"}}"#,
        ]
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()

        for invalidTransaction in invalidTransactions {
            #expect(try decoder.decode(PickyEventEnvelope.self, from: Data(invalidTransaction.utf8)).event == .unknown(type: "sessionProjectionTransaction"))
        }
        for invalidSnapshot in invalidSnapshots {
            #expect(try decoder.decode(PickyEventEnvelope.self, from: Data(invalidSnapshot.utf8)).event == .unknown(type: "sessionProjectionSnapshot"))
        }
    }

    /// The app declares what it can render instead of letting the daemon infer
    /// it from bridge capabilities, so macOS-only broadcasts stay gated on an
    /// explicit claim.
    @Test func registersDesktopClientProfileOnTheWire() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first {
            $0.lastPathComponent == "register-app-capabilities.command.json"
        })
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let fixture = try decoder.decode(PickyCommandEnvelope.self, from: Data(contentsOf: url))
        #expect(fixture.type == .registerAppCapabilities)
        #expect(fixture.profile == .desktop)
        #expect(fixture.capabilities == [
            "externalEntry", "pushToTalkControl", "settingsControl", "debugControl", "sessionProjectionV2",
        ])

        let encoder = JSONEncoder.pickyAgentProtocolEncoder()
        let built = PickyCommandEnvelope(
            id: fixture.id,
            type: .registerAppCapabilities,
            capabilities: fixture.capabilities,
            profile: .desktop
        )
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: encoder.encode(built)) == fixture)

        // A command that declares no profile must not put a key on the wire:
        // the daemon's capability fallback keys off its absence.
        let withoutProfile = PickyCommandEnvelope(id: fixture.id, type: .registerAppCapabilities, capabilities: fixture.capabilities)
        let object = try JSONSerialization.jsonObject(with: encoder.encode(withoutProfile)) as? [String: Any]
        #expect(object?["profile"] == nil)
    }

    @Test func keepsSwiftProjectionOwnershipInParityWithManifest() throws {
        let manifestURL = try #require(try fixtureURLs(in: "contracts/projection").first {
            $0.lastPathComponent == "session-field-ownership.json"
        })
        let ownership = try JSONDecoder().decode([PickySessionFieldOwnershipFixture].self, from: Data(contentsOf: manifestURL))

        #expect(Set(ownership.map(\.swiftStore)) == [
            "PickySessionActivityStore", "PickySessionArtifactStore", "PickySessionExtensionUiStore", "PickySessionAsyncTaskStore",
            "PickySessionLogStore", "PickySessionMessageStore", "PickySessionMetaStore", "PickySessionRevisionCursor",
            "PickySessionQueueStore", "PickySessionSubagentStore", "PickySessionTodoStore", "PickySessionToolStore",
            "not-projected",
        ])
        #expect(Set(ownership.filter { $0.swiftStore == "not-projected" }.map(\.field)) == [
            "asyncArchiveIntentId", "asyncControlJournal",
        ])
        #expect(ownership.allSatisfy { ["replace", "merge", "clear-if-omitted-explicit"].contains($0.snapshotSemantics) })
        #expect(Set(ownership.filter { $0.v2Mutation.contains("metaPatch") }.map(\.field)) == Set(PickySessionMetaPatch.CodingKeys.allCases.map(\.stringValue)))
    }
}

private struct PickySessionFieldOwnershipFixture: Decodable {
    let field: String
    let swiftStore: String
    let snapshotSemantics: String
    let v2Mutation: PickySessionFieldOwnershipMutationFixture
}

private enum PickySessionFieldOwnershipMutationFixture: Decodable {
    case single(String)
    case multiple([String])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let value = try? container.decode(String.self) {
            self = .single(value)
        } else {
            self = .multiple(try container.decode([String].self))
        }
    }

    func contains(_ value: String) -> Bool {
        switch self {
        case .single(let mutation): mutation == value
        case .multiple(let mutations): mutations.contains(value)
        }
    }
}

private func pointerOverlayEventData(extraRequestField: String = "") -> Data {
    """
    {
      "id":"event-pointer-legacy",
      "protocolVersion":"2026-07-23",
      "timestamp":"2026-07-19T00:00:00.000Z",
      "type":"pointerOverlayRequested",
      "request":{
        "id":"pointer-legacy",
        "x":640,
        "y":360,
        \(extraRequestField)
        "screenBounds":{"x":0,"y":0,"width":1728,"height":1117},
        "screenshotSize":{"width":1280,"height":827}
      }
    }
    """.data(using: .utf8)!
}

private func annotationOverlayRequest(
    from decoder: JSONDecoder,
    annotation: String
) throws -> PickyAnnotationOverlayRequest {
    let envelope = try decoder.decode(
        PickyEventEnvelope.self,
        from: annotationOverlayEventData(annotation: annotation)
    )
    guard case .annotationOverlayRequested(let request) = envelope.event else {
        throw AnnotationOverlayFixtureError.unexpectedEvent
    }
    return request
}

private func annotationOverlayEventData(annotation: String) -> Data {
    """
    {
      "id":"event-annotation-legacy",
      "protocolVersion":"2026-07-23",
      "timestamp":"2026-07-19T00:00:00.000Z",
      "type":"annotationOverlayRequested",
      "request":{
        "id":"annotation-legacy",
        "mode":"replace",
        "annotations":[\(annotation)]
      }
    }
    """.data(using: .utf8)!
}

private enum AnnotationOverlayFixtureError: Error {
    case unexpectedEvent
}

func fixtureURLs(in relativeDirectory: String) throws -> [URL] {
    var directory = URL(fileURLWithPath: #filePath)
    while directory.pathComponents.count > 1 {
        directory.deleteLastPathComponent()
        let candidate = directory.appendingPathComponent(relativeDirectory, isDirectory: true)
        if FileManager.default.fileExists(atPath: candidate.path) {
            return try FileManager.default.contentsOfDirectory(at: candidate, includingPropertiesForKeys: nil)
                .filter { $0.pathExtension == "json" }
                .sorted { $0.lastPathComponent < $1.lastPathComponent }
        }
    }
    return []
}
