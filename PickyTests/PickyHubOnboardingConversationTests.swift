//
//  PickyHubOnboardingConversationTests.swift
//  PickyTests
//
//  The Hub conversation's live Pickle card, its first-use next steps, the
//  reply a navigation request points at, and the unsent draft. The card is
//  driven through the real session view model; only the daemon client and the
//  system effects (files, macOS notification permission) are fakes.
//

import Foundation
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHubOnboardingConversationTests {
    private let start = Date(timeIntervalSince1970: 1_800_000_000.123)

    // MARK: - Live Pickle card

    @Test func cardFollowsTheRealSessionFromMissingToRunningToCompletedWithItsFile() throws {
        let harness = Harness()
        let directory = try TemporaryDirectory()
        defer { directory.remove() }
        let file = try directory.write("checklist.md", contents: "- passport\n")
        let store = harness.makeStore()

        // Before the projection has the session, the card claims nothing.
        #expect(store.model.phase == .unavailable)
        #expect(store.model.result == nil)
        #expect(!store.model.canOpenTask)

        harness.publish(status: .running)
        #expect(store.model.phase == .running)
        #expect(store.model.result == nil)
        #expect(store.model.canOpenTask)

        harness.publish(
            status: .completed,
            summary: "Created a checklist with 12 items.",
            artifacts: [harness.fileArtifact(file)]
        )
        #expect(store.model.phase == .completed)
        #expect(store.model.summary == "Created a checklist with 12 items.")
        guard case let .file(title, url) = try #require(store.model.result) else {
            Issue.record("a finished Pickle with a file offers that file")
            return
        }
        #expect(title == "checklist.md")
        #expect(url.lastPathComponent == "checklist.md")
        // Completion is passive: it shows with every notification off.
        #expect(!store.model.notifiesMacOSOnCompletion)
    }

    @Test func completedPickleWithNoFileOffersNoInventedResult() {
        let harness = Harness()
        let store = harness.makeStore()

        harness.publish(status: .completed, summary: "Nothing was written.")

        #expect(store.model.phase == .completed)
        #expect(store.model.result == nil)
        #expect(store.model.canOpenTask)
    }

    @Test func failedAndRunningPicklesNeverOfferAResult() throws {
        let harness = Harness()
        let directory = try TemporaryDirectory()
        defer { directory.remove() }
        let file = try directory.write("partial.md", contents: "draft")
        let store = harness.makeStore()

        harness.publish(status: .running, artifacts: [harness.fileArtifact(file)])
        #expect(store.model.result == nil)

        harness.publish(status: .failed, summary: "Ran out of time.", artifacts: [harness.fileArtifact(file)])
        #expect(store.model.phase == .failed)
        #expect(store.model.summary == "Ran out of time.")
        #expect(store.model.result == nil)
    }

    @Test func openingAResultStartsDocumentsButOnlyRevealsProgramsAndMissingFilesFail() async throws {
        let harness = Harness()
        let directory = try TemporaryDirectory()
        defer { directory.remove() }
        let document = try directory.write("notes.md", contents: "hello")
        let script = try directory.write("run.sh", contents: "#!/bin/sh\necho hi\n")
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
        let store = harness.makeStore()

        harness.publish(status: .completed, artifacts: [harness.fileArtifact(document)])
        await store.openResult()
        #expect(harness.system.opened.map(\.lastPathComponent) == ["notes.md"])
        #expect(harness.system.revealed.isEmpty)

        harness.publish(status: .completed, artifacts: [harness.fileArtifact(script)])
        await store.openResult()
        #expect(harness.system.opened.count == 1)
        #expect(harness.system.revealed.map(\.lastPathComponent) == ["run.sh"])

        // The file vanished after the card was drawn: say so, launch nothing.
        try FileManager.default.removeItem(at: script)
        await store.openResult()
        #expect(store.actionError != nil)
        #expect(harness.system.opened.count == 1)
        #expect(harness.system.revealed.count == 1)
    }

    @Test func openTaskReachesThePickleOnlyWhileItIsOnThisMac() {
        let harness = Harness()
        let store = harness.makeStore()

        store.openTask()
        #expect(harness.opened.ids.isEmpty)

        harness.publish(status: .running)
        store.openTask()
        #expect(harness.opened.ids == ["pickle-1"])
    }

    @Test func notificationChoiceSendsTheSessionCommandAndShowsTheProjectionAnswer() async throws {
        let harness = Harness()
        let store = harness.makeStore()
        harness.publish(status: .running, notifyMacOS: false)
        #expect(!store.model.notifiesMacOSOnCompletion)

        await store.setMacOSNotification(true)

        let command = try #require(harness.client.sentCommands.last)
        #expect(command.type == .setNotifyMacOSOnCompletion)
        #expect(command.sessionId == "pickle-1")
        #expect(command.enabled == true)
        #expect(store.model.notifiesMacOSOnCompletion)
        #expect(store.actionError == nil)
        #expect(!store.isChangingNotification)
    }

    @Test func failedNotificationChangeIsShownAndKeepsTheOldChoice() async {
        let harness = Harness()
        let store = harness.makeStore()
        harness.publish(status: .running, notifyMacOS: false)
        harness.client.shouldThrowOnSend = true

        await store.setMacOSNotification(true)

        #expect(store.actionError != nil)
        #expect(!store.model.notifiesMacOSOnCompletion)
        #expect(!store.isChangingNotification)

        // A later success clears the message.
        harness.client.shouldThrowOnSend = false
        await store.setMacOSNotification(true)
        #expect(store.actionError == nil)
        #expect(store.model.notifiesMacOSOnCompletion)
    }

    @Test func turningOnAsksMacOSOnlyWhenTheAnswerIsStillOpenAndSendsOnlyAfterItIsGranted() async throws {
        let harness = Harness()
        harness.authorization.status = .notDetermined
        harness.authorization.answerToRequest = .allowed
        let store = harness.makeStore()
        harness.publish(status: .running, notifyMacOS: false)

        await store.setMacOSNotification(true)

        #expect(harness.authorization.requests == 1)
        let command = try #require(harness.client.sentCommands.last)
        #expect(command.type == .setNotifyMacOSOnCompletion)
        #expect(command.enabled == true)
        #expect(!store.isNotificationBlockedBySystem)
    }

    @Test func turningOnWhenMacOSAlreadyAllowsNeverPrompts() async {
        let harness = Harness()
        let store = harness.makeStore()
        harness.publish(status: .running, notifyMacOS: false)

        await store.setMacOSNotification(true)

        #expect(harness.authorization.requests == 0)
        #expect(store.model.notifiesMacOSOnCompletion)
    }

    @Test func aRefusedPromptLeavesNotificationsOffAndPointsToSystemSettings() async {
        let harness = Harness()
        harness.authorization.status = .notDetermined
        harness.authorization.answerToRequest = .denied
        let store = harness.makeStore()
        harness.publish(status: .running, notifyMacOS: false)

        await store.setMacOSNotification(true)

        #expect(harness.client.sentCommands.isEmpty)
        #expect(!store.model.notifiesMacOSOnCompletion)
        #expect(store.isNotificationBlockedBySystem)
        #expect(store.actionError == nil)

        store.openNotificationSettings()
        #expect(harness.authorization.settingsOpened == 1)
    }

    @Test func aDeniedMacOSSettingIsNotPromptedAgainAndAGrantInSettingsWorksOnTheNextTry() async throws {
        let harness = Harness()
        harness.authorization.status = .denied
        let store = harness.makeStore()
        harness.publish(status: .running, notifyMacOS: false)

        await store.setMacOSNotification(true)
        #expect(harness.authorization.requests == 0)
        #expect(harness.client.sentCommands.isEmpty)
        #expect(store.isNotificationBlockedBySystem)

        // The user allows Picky in System Settings and comes back.
        harness.authorization.status = .allowed
        await store.setMacOSNotification(true)

        #expect(try #require(harness.client.sentCommands.last).enabled == true)
        #expect(!store.isNotificationBlockedBySystem)
    }

    @Test func aSwitchThatIsOnReportsWhenMacOSWouldNotDeliverWithoutPrompting() async {
        let harness = Harness()
        harness.authorization.status = .denied
        let store = harness.makeStore()
        harness.publish(status: .running, notifyMacOS: true)

        await store.refreshNotificationAuthorization()
        #expect(store.model.notifiesMacOSOnCompletion)
        #expect(store.isNotificationBlockedBySystem)

        harness.authorization.status = .allowed
        await store.refreshNotificationAuthorization()
        #expect(!store.isNotificationBlockedBySystem)

        // An answer that is still open is not a refusal: delivery asks when it first needs to.
        harness.authorization.status = .notDetermined
        await store.refreshNotificationAuthorization()
        #expect(!store.isNotificationBlockedBySystem)
        #expect(harness.authorization.requests == 0)
    }

    @Test func turningOffNeedsNoPermissionAndClearsTheWarning() async throws {
        let harness = Harness()
        harness.authorization.status = .denied
        let store = harness.makeStore()
        harness.publish(status: .running, notifyMacOS: true)
        await store.refreshNotificationAuthorization()
        #expect(store.isNotificationBlockedBySystem)

        await store.setMacOSNotification(false)

        #expect(harness.authorization.requests == 0)
        #expect(try #require(harness.client.sentCommands.last).enabled == false)
        #expect(!store.isNotificationBlockedBySystem)
    }

    @Test func aFinishedPickleCannotStillAskForANotification() async {
        let harness = Harness()
        let store = harness.makeStore()
        harness.publish(status: .completed)

        await store.setMacOSNotification(true)

        #expect(harness.client.sentCommands.isEmpty)
        #expect(!store.model.notifiesMacOSOnCompletion)
    }

    @Test func aHandedOffDecisionResolvesToTheCardOfItsRealSession() throws {
        let harness = Harness()
        let decision = PickyMainDelegationDecision(
            id: "decision-1",
            state: .pickle,
            title: "Trip checklist",
            instructions: "Make a checklist",
            cwd: "/tmp/trip",
            question: nil,
            createdAt: start,
            updatedAt: start,
            fromTaskId: nil,
            taskId: nil,
            pickle: PickyMainDelegationPickle(state: .created, sessionId: "pickle-1", error: nil)
        )
        let items = PickyMainTaskPresentation.timelineItems(
            messages: [PickyMainAgentMessage(role: .user, text: "hand it off", createdAt: start.addingTimeInterval(-5))],
            snapshot: PickyMainTasksSnapshot(tasks: [], decisions: [decision])
        )
        let row = try #require(items.compactMap { item -> PickyMainDelegationRowModel? in
            if case .decision(let row) = item { return row }
            return nil
        }.first)
        #expect(row.isRecord)
        let sessionID = try #require(row.pickleSessionID)

        let store = harness.makeStore(sessionID: sessionID, fallbackTitle: row.decision.title)
        // The Pickle is not in the projection yet: the card keeps the decision's title and claims no state.
        #expect(store.model.title == "Trip checklist")
        #expect(store.model.phase == .unavailable)

        harness.publish(status: .running)
        #expect(store.model.title == "여행 준비 목록 만들기")
        #expect(store.model.phase == .running)
    }

    // MARK: - First-use next steps

    @Test func nextStepsAppearOnlyForAShortConversationAfterTheFirstAnswer() {
        let first = messages(.user, .assistant)
        let firstReply = start.addingTimeInterval(1)

        #expect(PickyHubOnboardingNextStepsPolicy.isVisible(firstReplyDate: firstReply, items: timeline(first)))
        #expect(!PickyHubOnboardingNextStepsPolicy.isVisible(firstReplyDate: nil, items: timeline(first)))
        #expect(!PickyHubOnboardingNextStepsPolicy.isVisible(firstReplyDate: firstReply, items: []))

        let busy = messages(.user, .assistant, .user, .assistant, .user, .assistant)
        #expect(!PickyHubOnboardingNextStepsPolicy.isVisible(firstReplyDate: firstReply, items: timeline(busy)))
    }

    @Test func nextStepsDoNotComeBackInANewSessionThatNeverHadTheFirstAnswer() {
        // The first answer was written an hour ago. "New session" cleared that
        // transcript; the short conversation now in its place has a different reply.
        let firstReply = start.addingTimeInterval(1)
        let newSession = (0..<2).map { index in
            PickyMainAgentMessage(
                role: index == 0 ? .user : .assistant,
                text: "new \(index)",
                createdAt: start.addingTimeInterval(3_600 + Double(index))
            )
        }

        #expect(!PickyHubOnboardingNextStepsPolicy.isVisible(firstReplyDate: firstReply, items: timeline(newSession)))
        #expect(!PickyHubOnboardingNextStepsPolicy.isVisible(firstReplyDate: firstReply, items: []))
    }

    @Test func nextStepsStepAsideOnceTheUserHandsWorkOff() {
        let decision = PickyMainDelegationDecision(
            id: "decision-1",
            state: .pending,
            title: "Trip checklist",
            instructions: "Make a checklist",
            cwd: nil,
            question: "Hand this to a Pickle?",
            createdAt: start.addingTimeInterval(1),
            updatedAt: start.addingTimeInterval(1),
            fromTaskId: nil,
            taskId: nil,
            pickle: nil
        )
        let items = PickyMainTaskPresentation.timelineItems(
            messages: messages(.user, .assistant),
            snapshot: PickyMainTasksSnapshot(tasks: [], decisions: [decision])
        )

        #expect(!PickyHubOnboardingNextStepsPolicy.isVisible(firstReplyDate: start.addingTimeInterval(1), items: items))
    }

    // MARK: - Reply target

    @Test func replyTargetFindsTheAssistantMessageWrittenAtThatTime() throws {
        let items = timeline(messages(.user, .assistant, .user, .assistant))
        let target = items.compactMap { item -> PickyMainAgentMessage? in
            if case .message(let message) = item, message.role == .assistant { return message }
            return nil
        }[0]

        let id = try #require(PickyHubConversationReplyTarget.itemID(for: target.createdAt, in: items))
        #expect(id == PickyMainConversationTimelineItem.message(target).id)
        // A date that survived a millisecond JSON round trip still matches.
        #expect(PickyHubConversationReplyTarget.itemID(for: target.createdAt.addingTimeInterval(0.0004), in: items) == id)
    }

    @Test func replyTargetIgnoresUserMessagesAndWaitsForAMessageThatHasNotArrived() {
        let items = timeline(messages(.user))
        let userDate = start

        #expect(PickyHubConversationReplyTarget.itemID(for: userDate, in: items) == nil)

        let later = timeline(messages(.user, .assistant))
        let replyDate = start.addingTimeInterval(1)
        #expect(PickyHubConversationReplyTarget.itemID(for: replyDate, in: items) == nil)
        #expect(PickyHubConversationReplyTarget.itemID(for: replyDate, in: later) != nil)
    }

    @Test func replyRequestWaitsForTheTranscriptThenScrollsToTheReplyOrFallsBackToTheLatest() {
        let replyDate = start.addingTimeInterval(1)
        let loaded = timeline(messages(.user, .assistant, .user, .assistant))

        #expect(PickyHubConversationReplyTarget.resolution(for: nil, in: loaded, hasLoadedMessages: true) == .none)
        // Not loaded yet: the reply may still arrive, so keep waiting.
        #expect(PickyHubConversationReplyTarget.resolution(for: replyDate, in: [], hasLoadedMessages: false) == .waiting)
        guard case .scroll = PickyHubConversationReplyTarget.resolution(for: replyDate, in: loaded, hasLoadedMessages: true) else {
            Issue.record("a loaded transcript with the reply scrolls to it")
            return
        }
        // Loaded without that reply (new session): do not wait for ever.
        #expect(PickyHubConversationReplyTarget.resolution(for: start.addingTimeInterval(500), in: loaded, hasLoadedMessages: true) == .showLatest)
        #expect(PickyHubConversationReplyTarget.resolution(for: replyDate, in: [], hasLoadedMessages: true) == .showLatest)
    }

    // MARK: - Draft

    @Test func aRefusedSendKeepsTheWholeDraftAndSaysWhySetupIsNeeded() async throws {
        let fixture = try PickyHubRenderGalleryFixture()
        defer { fixture.removeTemporaryState() }
        let companion = fixture.dependencies.companionManager
        companion.requestReadinessGate = { false }
        let draft = fixture.dependencies.conversationDraft
        draft.text = "Plan three days in Seoul"

        let sent = await draft.submit(using: { await companion.sendDirectMessage($0) })

        #expect(!sent)
        #expect(draft.text == "Plan three days in Seoul")
        #expect(companion.directMessageError != nil)
    }

    @Test func aSentDraftClearsButWordsTypedWhileSendingStay() async {
        let draft = PickyHubConversationDraftStore()
        draft.text = "first question"

        #expect(await draft.submit(using: { _ in true }))
        #expect(draft.text.isEmpty)

        draft.text = "second question"
        let sent = await draft.submit(using: { message in
            // The user keeps typing while the reply is pending.
            draft.text = message + " and a follow-up"
            return true
        })
        #expect(sent)
        #expect(draft.text == "second question and a follow-up")
    }

    @Test func aBlankDraftIsNeverSent() async {
        let draft = PickyHubConversationDraftStore()
        draft.text = "  \n "
        var calls = 0

        let sent = await draft.submit(using: { _ in calls += 1; return true })

        #expect(!sent)
        #expect(calls == 0)
        #expect(draft.text == "  \n ")
    }

    // MARK: - Fixtures

    private func messages(_ roles: PickyMainAgentMessage.Role...) -> [PickyMainAgentMessage] {
        roles.enumerated().map { index, role in
            PickyMainAgentMessage(role: role, text: "message \(index)", createdAt: start.addingTimeInterval(Double(index)))
        }
    }

    private func timeline(_ messages: [PickyMainAgentMessage]) -> [PickyMainConversationTimelineItem] {
        PickyMainTaskPresentation.timelineItems(messages: messages, snapshot: .empty)
    }
}

// MARK: - Harness

@MainActor
private final class Harness {
    let client = FakePickyAgentClient()
    let sessions: PickySessionListViewModel
    let system = SystemRecorder()
    let opened = OpenedRecorder()
    /// macOS allows notifications unless a test says otherwise.
    let authorization = FakeNotificationAuthorization()
    private let events = PickyProjectionEventFixtures()
    private let start = Date(timeIntervalSince1970: 1_800_000_000)
    private var tick = 0

    init() {
        sessions = PickySessionListViewModel(client: client, notificationCenter: PickyNoopNotificationCenter())
    }

    func makeStore(sessionID: String = "pickle-1", fallbackTitle: String = "Trip checklist") -> PickyHubPickleCardStore {
        let recorder = opened
        let system = system
        return PickyHubPickleCardStore(
            sessionID: sessionID,
            fallbackTitle: fallbackTitle,
            sessions: sessions,
            opener: PickyPickleOpener(canOpen: { _ in true }, open: { recorder.ids.append($0) }),
            system: PickyHubPickleSystemActions(
                openFile: { system.opened.append($0) },
                revealFile: { system.revealed.append($0) },
                openURL: { system.urls.append($0) }
            ),
            notificationAuthorization: authorization.boundary
        )
    }

    func publish(
        status: PickySessionStatus,
        summary: String = "",
        artifacts: [PickyArtifact] = [],
        notifyMacOS: Bool? = nil
    ) {
        tick += 1
        let session = PickyAgentSession(
            id: "pickle-1",
            title: "여행 준비 목록 만들기",
            status: status,
            cwd: "/tmp/trip",
            createdAt: start,
            updatedAt: start.addingTimeInterval(Double(tick)),
            lastSummary: summary,
            logs: [],
            tools: [],
            artifacts: artifacts,
            changedFiles: [],
            notifyMacOSOnCompletion: notifyMacOS
        )
        sessions.apply(.protocolEvent(events.snapshotEnvelope(session: session)))
    }

    func fileArtifact(_ url: URL) -> PickyArtifact {
        PickyArtifact(
            id: "artifact-\(url.lastPathComponent)",
            kind: "file",
            title: url.lastPathComponent,
            path: url.path,
            url: nil,
            updatedAt: start.addingTimeInterval(1)
        )
    }
}

/// Stands in for the macOS notification permission. Nothing here can prompt.
@MainActor
private final class FakeNotificationAuthorization {
    var status: PickyHubNotificationAuthorization.Status = .allowed
    /// What the user answers when asked while the status is `notDetermined`.
    var answerToRequest: PickyHubNotificationAuthorization.Status = .allowed
    private(set) var requests = 0
    private(set) var settingsOpened = 0

    var boundary: PickyHubNotificationAuthorization {
        PickyHubNotificationAuthorization(
            currentStatus: { self.status },
            requestAuthorization: {
                self.requests += 1
                self.status = self.answerToRequest
                return self.status
            },
            openSystemSettings: { self.settingsOpened += 1 }
        )
    }
}

private final class SystemRecorder {
    var opened: [URL] = []
    var revealed: [URL] = []
    var urls: [URL] = []
}

private final class OpenedRecorder {
    var ids: [String] = []
}

private struct TemporaryDirectory {
    let url: URL

    init() throws {
        url = FileManager.default.temporaryDirectory.appendingPathComponent("PickyHubPickleCard-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    }

    func write(_ name: String, contents: String) throws -> URL {
        let file = url.appendingPathComponent(name)
        try contents.write(to: file, atomically: true, encoding: .utf8)
        return file
    }

    func remove() {
        try? FileManager.default.removeItem(at: url)
    }
}
