//
//  PickySessionComposerDraftControllerTests.swift
//  PickyTests
//
//  Characterization coverage for the composer-draft controller that owns
//  draft persistence, attachment persistence, pending request state, and
//  ViewModel-facing draft mutations.
//

import XCTest
@testable import Picky

@MainActor
final class PickySessionComposerDraftControllerTests: XCTestCase {
    func testPersistedDraftAndAttachmentPathsReadThroughStores() {
        let draftStore = FakeControllerComposerDraftStore(drafts: ["session-1": "saved draft"])
        let attachmentStore = FakeControllerComposerAttachmentDraftStore(attachments: [
            "session-1": ["/tmp/exists.png", "/tmp/missing.png", "picky://meeting/m_1"]
        ])
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: attachmentStore,
            fileExists: { $0 == "/tmp/exists.png" }
        )

        XCTAssertEqual(controller.persistedDraft(for: "session-1"), "saved draft")
        XCTAssertEqual(controller.persistedDraft(for: "unknown"), "")
        // A pasted picky:// link chip has no file on disk and survives the restore.
        XCTAssertEqual(controller.persistedAttachmentPaths(for: "session-1"), ["/tmp/exists.png", "picky://meeting/m_1"])
    }

    func testComposerSendLockAllowsOneSendPerSessionUntilTheVerdict() {
        let controller = PickySessionComposerDraftController(
            draftStore: FakeControllerComposerDraftStore(),
            attachmentStore: FakeControllerComposerAttachmentDraftStore()
        )

        XCTAssertTrue(controller.beginSubmission(sessionID: "session-1"))
        // Repeated Returns while the first send waits must not send again,
        // even from a composer rebuilt after a Pickle switch.
        XCTAssertFalse(controller.beginSubmission(sessionID: "session-1"))
        XCTAssertTrue(controller.isSubmissionInFlight(sessionID: "session-1"))
        // Other Pickles keep sending.
        XCTAssertTrue(controller.beginSubmission(sessionID: "session-2"))

        controller.endSubmission(sessionID: "session-1")
        XCTAssertFalse(controller.isSubmissionInFlight(sessionID: "session-1"))
        XCTAssertTrue(controller.beginSubmission(sessionID: "session-1"))
    }

    func testRefusedSendComesBackAheadOfTextTypedWhileItWaited() {
        let draftStore = FakeControllerComposerDraftStore()
        let attachmentStore = FakeControllerComposerAttachmentDraftStore()
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: attachmentStore,
            fileExists: { $0 != "/tmp/reaped.png" },
            makeRequestID: { kind in "\(kind.rawValue)-id" },
            draftPersistDelay: .seconds(60)
        )
        // The composer cleared the send, then the user kept typing and attached a file.
        controller.clearDraft(sessionID: "session-1")
        controller.updateDraft("typed later", sessionID: "session-1")
        controller.updateAttachmentPaths(["/tmp/later.png"], sessionID: "session-1")

        controller.restoreFailedSubmission(
            draft: "first message",
            // A temporary screenshot cleaned up while the send waited does not come back.
            attachmentPaths: ["/tmp/sent.png", "/tmp/reaped.png"],
            notice: "Not sent",
            sessionID: "session-1"
        )

        // Whatever composer is mounted next applies this request.
        XCTAssertEqual(controller.request(for: "session-1"), PickyComposerDraftRequest(
            id: "restore-id",
            text: "first message\n\ntyped later",
            attachmentPaths: ["/tmp/sent.png", "/tmp/later.png"],
            notice: "Not sent"
        ))
        // It also survives an app quit before any composer shows it.
        XCTAssertEqual(draftStore.drafts["session-1"], "first message\n\ntyped later")
        XCTAssertEqual(attachmentStore.attachments["session-1"], ["/tmp/sent.png", "/tmp/later.png"])
    }

    func testSentMessageStaysDimmedUntilAgentdRendersIt() {
        let sentAt = Date(timeIntervalSince1970: 1_000)
        let optimistic = [PickyComposerOptimisticMessage(id: UUID(), text: "계속", createdAt: sentAt)]
        typealias Visibility = PickyComposerOptimisticMessageVisibility

        // An earlier identical message is history, not this send.
        XCTAssertEqual(Visibility.visible(optimistic,
            committedUserMessages: [PickySubmittedUserMessage(text: "계속", createdAt: sentAt.addingTimeInterval(-60))],
            queuedInputs: []), optimistic)
        // agentd journaled it: the real bubble takes over.
        XCTAssertEqual(Visibility.visible(optimistic,
            committedUserMessages: [PickySubmittedUserMessage(text: "계속\n", createdAt: sentAt.addingTimeInterval(0.2))],
            queuedInputs: []), [])
        // agentd queued it as a steer: its dimmed queued bubble takes over.
        XCTAssertEqual(Visibility.visible(optimistic,
            committedUserMessages: [],
            queuedInputs: [PickyQueueItem(text: "envelope", enqueuedAt: sentAt.addingTimeInterval(0.1), id: "q1", displayText: "계속")]), [])
    }

    func testOptimisticMessageLeavesOnFailureAtOnceAndAfterAcceptanceEventually() async throws {
        let controller = PickySessionComposerDraftController(
            draftStore: FakeControllerComposerDraftStore(),
            attachmentStore: FakeControllerComposerAttachmentDraftStore(),
            acceptedOptimisticLinger: .milliseconds(20)
        )

        let failed = controller.showOptimisticMessage(text: "refused", sessionID: "session-1")
        let accepted = controller.showOptimisticMessage(text: "taken", sessionID: "session-1")
        XCTAssertEqual(controller.optimisticMessages(for: "session-1").map(\.text), ["refused", "taken"])
        XCTAssertTrue(controller.optimisticMessages(for: "session-2").isEmpty)

        controller.dropOptimisticMessage(id: failed, sessionID: "session-1")
        XCTAssertEqual(controller.optimisticMessages(for: "session-1").map(\.text), ["taken"])

        // A follow-up agentd queues to the scheduled surface never reaches the thread,
        // so an accepted bubble must not stay forever.
        controller.acceptOptimisticMessage(id: accepted, sessionID: "session-1")
        XCTAssertEqual(controller.optimisticMessages(for: "session-1").map(\.isAccepted), [true])
        let deadline = Date().addingTimeInterval(2)
        while !controller.optimisticMessages(for: "session-1").isEmpty, Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(controller.optimisticMessages(for: "session-1").isEmpty)
    }

    func testUpdateDraftDefersStoreWriteButReadsBackImmediately() {
        let draftStore = FakeControllerComposerDraftStore()
        let attachmentStore = FakeControllerComposerAttachmentDraftStore()
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: attachmentStore,
            draftPersistDelay: .seconds(60)
        )

        controller.updateDraft("h", sessionID: "session-1")
        controller.updateDraft("hello", sessionID: "session-1")
        controller.updateAttachmentPaths(["/tmp/a.png", " /tmp/b.png "], sessionID: "session-1")

        // Keystrokes stay in memory; readers still see the latest text.
        XCTAssertEqual(draftStore.setDraftCallCount, 0)
        XCTAssertEqual(controller.persistedDraft(for: "session-1"), "hello")
        XCTAssertEqual(attachmentStore.attachments["session-1"], ["/tmp/a.png", " /tmp/b.png "])

        controller.flushPendingDrafts()

        XCTAssertEqual(draftStore.drafts["session-1"], "hello")
        XCTAssertEqual(draftStore.setDraftCallCount, 1)
    }

    func testUpdateDraftPersistsOnceAfterTypingPauses() async throws {
        let draftStore = FakeControllerComposerDraftStore()
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: FakeControllerComposerAttachmentDraftStore(),
            draftPersistDelay: .milliseconds(20)
        )

        for text in ["a", "ab", "abc"] {
            controller.updateDraft(text, sessionID: "session-1")
        }
        let deadline = Date().addingTimeInterval(2)
        while draftStore.drafts["session-1"] == nil, Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }

        XCTAssertEqual(draftStore.drafts["session-1"], "abc")
        XCTAssertEqual(draftStore.setDraftCallCount, 1)
    }

    func testExplicitDraftWritesSupersedePendingTypedDraft() {
        let draftStore = FakeControllerComposerDraftStore()
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: FakeControllerComposerAttachmentDraftStore(),
            makeRequestID: { kind in "\(kind.rawValue)-id" },
            draftPersistDelay: .seconds(60)
        )

        // Append merges with the not-yet-persisted typed text.
        controller.updateDraft("typed", sessionID: "session-1")
        XCTAssertTrue(controller.appendText("added", sessionID: "session-1"))
        XCTAssertEqual(draftStore.drafts["session-1"], "typed\n\nadded")

        // A sent/cleared draft must not come back when the debounce fires.
        controller.updateDraft("about to send", sessionID: "session-2")
        controller.clearDraft(sessionID: "session-2")
        controller.flushPendingDrafts()

        XCTAssertEqual(draftStore.drafts["session-1"], "typed\n\nadded")
        XCTAssertNil(draftStore.drafts["session-2"])
        XCTAssertEqual(controller.persistedDraft(for: "session-2"), "")
    }

    func testPruneDropsPendingDraftsForRemovedSessions() {
        let draftStore = FakeControllerComposerDraftStore()
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: FakeControllerComposerAttachmentDraftStore(),
            draftPersistDelay: .seconds(60)
        )

        controller.updateDraft("keep", sessionID: "live")
        controller.updateDraft("gone", sessionID: "removed")
        controller.prune(knownSessionIDs: ["live"])
        controller.flushPendingDrafts()

        XCTAssertEqual(draftStore.drafts["live"], "keep")
        XCTAssertNil(draftStore.drafts["removed"])
    }

    func testAppendTextTrimsMergesExistingDraftCreatesRequestAndPersists() {
        let draftStore = FakeControllerComposerDraftStore(drafts: ["session-1": "기존 메모"])
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: FakeControllerComposerAttachmentDraftStore(),
            makeRequestID: { kind in "\(kind.rawValue)-id" }
        )

        let didAppend = controller.appendText("  /tmp/picky/shot-1.jpg\n이거 보여?  ", sessionID: "session-1")

        let expected = "기존 메모\n\n/tmp/picky/shot-1.jpg\n이거 보여?"
        XCTAssertTrue(didAppend)
        XCTAssertEqual(controller.request(for: "session-1"), PickyComposerDraftRequest(id: "append-id", text: expected))
        XCTAssertEqual(draftStore.drafts["session-1"], expected)
    }

    func testAppendTextIgnoresWhitespaceOnlyInput() {
        let draftStore = FakeControllerComposerDraftStore(drafts: ["session-1": "keep"])
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: FakeControllerComposerAttachmentDraftStore()
        )

        XCTAssertFalse(controller.appendText(" \n\t ", sessionID: "session-1"))

        XCTAssertNil(controller.request(for: "session-1"))
        XCTAssertEqual(draftStore.drafts["session-1"], "keep")
    }

    func testReplaceTextTrimsCreatesRequestAndPersists() {
        let draftStore = FakeControllerComposerDraftStore(drafts: ["session-1": "old"])
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: FakeControllerComposerAttachmentDraftStore(),
            makeRequestID: { kind in "\(kind.rawValue)-id" }
        )

        XCTAssertTrue(controller.replaceText("  revised message  ", sessionID: "session-1"))

        XCTAssertEqual(controller.request(for: "session-1"), PickyComposerDraftRequest(id: "replace-id", text: "revised message"))
        XCTAssertEqual(draftStore.drafts["session-1"], "revised message")
    }

    func testClearDraftRemovesRequestDraftAndAttachmentsForOneSession() {
        let draftStore = FakeControllerComposerDraftStore(drafts: [
            "session-1": "remove",
            "session-2": "keep"
        ])
        let attachmentStore = FakeControllerComposerAttachmentDraftStore(attachments: [
            "session-1": ["/tmp/remove.png"],
            "session-2": ["/tmp/keep.png"]
        ])
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: attachmentStore,
            makeRequestID: { _ in "request-id" }
        )
        XCTAssertTrue(controller.replaceText("remove", sessionID: "session-1"))

        controller.clearDraft(sessionID: "session-1")

        XCTAssertNil(controller.request(for: "session-1"))
        XCTAssertNil(draftStore.drafts["session-1"])
        XCTAssertEqual(draftStore.drafts["session-2"], "keep")
        XCTAssertNil(attachmentStore.attachments["session-1"])
        XCTAssertEqual(attachmentStore.attachments["session-2"], ["/tmp/keep.png"])
    }

    func testConsumeRequestClearsOnlyMatchingRequestID() {
        let controller = PickySessionComposerDraftController(
            draftStore: FakeControllerComposerDraftStore(),
            attachmentStore: FakeControllerComposerAttachmentDraftStore(),
            makeRequestID: { _ in "current-id" }
        )
        XCTAssertTrue(controller.replaceText("draft", sessionID: "session-1"))

        controller.consumeRequest(sessionID: "session-1", requestID: "stale-id")
        XCTAssertNotNil(controller.request(for: "session-1"))

        controller.consumeRequest(sessionID: "session-1", requestID: "current-id")
        XCTAssertNil(controller.request(for: "session-1"))
    }

    func testPruneWithEmptyKnownSessionIDsKeepsPersistedDraftsAndAttachments() {
        let draftStore = FakeControllerComposerDraftStore(drafts: [
            "session-1": "unsent draft"
        ])
        let attachmentStore = FakeControllerComposerAttachmentDraftStore(attachments: [
            "session-1": ["/tmp/unsent.png"]
        ])
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: attachmentStore,
            makeRequestID: { _ in "request-id" }
        )
        controller.primeRequest(sessionID: "session-1", requestID: "request-id", text: "unsent draft")

        controller.prune(knownSessionIDs: [])

        XCTAssertNil(controller.request(for: "session-1"))
        XCTAssertNil(draftStore.prunedKnownSessionIDs)
        XCTAssertNil(attachmentStore.prunedKnownSessionIDs)
        XCTAssertEqual(draftStore.drafts, ["session-1": "unsent draft"])
        XCTAssertEqual(attachmentStore.attachments, ["session-1": ["/tmp/unsent.png"]])
    }

    func testPrimeAndPruneRequestsAndStores() {
        let draftStore = FakeControllerComposerDraftStore(drafts: [
            "keep": "keep draft",
            "remove": "remove draft"
        ])
        let attachmentStore = FakeControllerComposerAttachmentDraftStore(attachments: [
            "keep": ["/tmp/keep.png"],
            "remove": ["/tmp/remove.png"]
        ])
        let controller = PickySessionComposerDraftController(
            draftStore: draftStore,
            attachmentStore: attachmentStore,
            makeRequestID: { _ in "unused" }
        )
        controller.primeRequest(sessionID: "keep", requestID: "request-keep", text: "keep request")
        controller.primeRequest(sessionID: "remove", requestID: "request-remove", text: "remove request")

        controller.prune(knownSessionIDs: ["keep"])

        XCTAssertEqual(controller.request(for: "keep"), PickyComposerDraftRequest(id: "request-keep", text: "keep request"))
        XCTAssertNil(controller.request(for: "remove"))
        XCTAssertEqual(draftStore.prunedKnownSessionIDs, ["keep"])
        XCTAssertEqual(attachmentStore.prunedKnownSessionIDs, ["keep"])
        XCTAssertEqual(draftStore.drafts, ["keep": "keep request"])
        XCTAssertEqual(attachmentStore.attachments, ["keep": ["/tmp/keep.png"]])
    }
}

private final class FakeControllerComposerDraftStore: PickyComposerDraftStoring {
    var drafts: [String: String]
    var prunedKnownSessionIDs: Set<String>?
    private(set) var setDraftCallCount = 0

    init(drafts: [String: String] = [:]) {
        self.drafts = drafts
    }

    func draft(for sessionID: String) -> String? {
        drafts[sessionID]
    }

    func setDraft(_ draft: String?, for sessionID: String) {
        setDraftCallCount += 1
        if let draft, !draft.isEmpty {
            drafts[sessionID] = draft
        } else {
            drafts.removeValue(forKey: sessionID)
        }
    }

    func prune(knownSessionIDs: Set<String>) {
        prunedKnownSessionIDs = knownSessionIDs
        drafts = drafts.filter { knownSessionIDs.contains($0.key) }
    }
}

private final class FakeControllerComposerAttachmentDraftStore: PickyComposerAttachmentDraftStoring {
    var attachments: [String: [String]]
    var prunedKnownSessionIDs: Set<String>?

    init(attachments: [String: [String]] = [:]) {
        self.attachments = attachments
    }

    func attachmentPaths(for sessionID: String) -> [String] {
        attachments[sessionID] ?? []
    }

    func setAttachmentPaths(_ paths: [String], for sessionID: String) {
        if paths.isEmpty {
            attachments.removeValue(forKey: sessionID)
        } else {
            attachments[sessionID] = paths
        }
    }

    func prune(knownSessionIDs: Set<String>) {
        prunedKnownSessionIDs = knownSessionIDs
        attachments = attachments.filter { knownSessionIDs.contains($0.key) }
    }
}
