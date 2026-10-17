//
//  PickyOnboardingTests.swift
//  PickyTests
//
//  First-run setup outcomes through the real store and a temporary settings
//  file: who is sent through setup, which step is shown from live readiness,
//  which reply finishes the practice request, and what survives a relaunch.
//

import Foundation
import Testing
@testable import Picky

@MainActor
private struct OnboardingFixture {
    let root: URL
    let settingsStore: PickySettingsStore

    init() {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-onboarding-\(UUID().uuidString)", isDirectory: true)
        settingsStore = PickySettingsStore(appSupportRoot: root)
    }

    func makeStore() -> PickyOnboardingStore {
        PickyOnboardingStore(settingsStore: settingsStore)
    }

    /// A store at the practice step, as after opening the sample page.
    func practiceStore() -> PickyOnboardingStore {
        let store = makeStore()
        store.updateReadiness(.allReady())
        store.beginPractice()
        return store
    }

    func writeLegacySettings(extra: String = "") throws {
        try FileManager.default.createDirectory(
            at: settingsStore.url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        let json = """
        {
          "defaultCwd": "/tmp",
          "worktreeParent": "",
          "preferredToolVisibility": "visible in context only",
          "readOnlyInvestigationPreference": true,
          "daemonPath": "/tmp/agentd",
          "logPath": "/tmp/logs"\(extra)
        }
        """
        try Data(json.utf8).write(to: settingsStore.url)
    }
}

private let sampleReplyDate = Date(timeIntervalSince1970: 1_800_000_000.123)

@MainActor private func assistantMessage(_ text: String, at date: Date) -> PickyMainAgentMessage {
    PickyMainAgentMessage(role: .assistant, text: text, createdAt: date)
}

struct PickyOnboardingTests {
    // MARK: - Who sees setup

    @MainActor @Test func freshInstallStartsSetupButExistingSettingsFilesNever() throws {
        let fresh = OnboardingFixture()
        #expect(fresh.makeStore().isPresented)
        #expect(fresh.makeStore().stage == .account)

        let existing = OnboardingFixture()
        try existing.writeLegacySettings()
        let store = existing.makeStore()
        #expect(!store.isPresented)
        #expect(store.stage == .completed)
    }

    @MainActor @Test func unreadableProgressInSettingsFileNeverSendsAnExistingUserBackThroughSetup() throws {
        for value in [#""oops""#, #"{"completion": "somethingNewer"}"#] {
            let fixture = OnboardingFixture()
            try fixture.writeLegacySettings(extra: #", "onboardingProgress": \#(value)"#)
            #expect(!fixture.makeStore().isPresented)
        }
    }

    // MARK: - Steps follow live readiness

    @MainActor @Test func stepFollowsAccountThenPermissionsThenReady() {
        let store = OnboardingFixture().makeStore()
        store.updateReadiness(PickyOnboardingReadiness(modelState: .missing, microphone: true))
        #expect(store.stage == .account)

        store.updateReadiness(PickyOnboardingReadiness(modelState: .failed("offline"), microphone: true))
        #expect(store.stage == .account)

        store.updateReadiness(PickyOnboardingReadiness(modelState: .ready, microphone: true))
        #expect(store.stage == .permissions)

        store.updateReadiness(.allReady())
        // Everything is granted, but the user moves on from the permissions step themselves.
        #expect(store.stage == .permissions)
        store.confirmPermissions()
        #expect(store.stage == .ready)
    }

    @MainActor @Test func alreadyPreparedMacGoesStraightToReady() {
        let store = OnboardingFixture().makeStore()
        store.updateReadiness(.allReady())
        #expect(store.stage == .ready)
    }

    @MainActor @Test func speechRecognitionIsRequiredOnlyForTheAppleSpeechProvider() {
        var readiness = PickyOnboardingReadiness.allReady(requiresSpeechRecognition: true)
        readiness.speechRecognition = false
        #expect(!readiness.canStartRequests)
        #expect(readiness.requiredCount == 5)

        readiness.requiresSpeechRecognition = false
        #expect(readiness.canStartRequests)
        #expect(readiness.requiredCount == 4)
    }

    @MainActor @Test func accountWithoutModelsNeverCountsAsReady() {
        var readiness = PickyOnboardingReadiness.allReady()
        for state in [PickyOnboardingReadiness.ModelState.checking, .missing, .failed("x")] {
            readiness.modelState = state
            #expect(!readiness.canStartRequests)
        }
    }

    @MainActor @Test func briefModelRecheckDuringPracticeKeepsTheStepButLostAccountDoesNot() {
        let store = OnboardingFixture().practiceStore()
        var readiness = PickyOnboardingReadiness.allReady()
        readiness.modelState = .checking
        store.updateReadiness(readiness)
        #expect(store.stage == .practice)

        readiness.modelState = .missing
        store.updateReadiness(readiness)
        #expect(store.stage == .account)
    }

    // MARK: - Skipping

    @MainActor @Test func skippingIsIgnoredUntilTheMacIsReady() async {
        let fixture = OnboardingFixture()
        let store = fixture.makeStore()
        store.finishWithoutPractice()
        #expect(store.isPresented)

        store.updateReadiness(PickyOnboardingReadiness(modelState: .ready))
        store.finishWithoutPractice()
        #expect(store.isPresented)

        store.updateReadiness(.allReady())
        store.confirmPermissions()
        store.finishWithoutPractice()
        await store.flushPersistence()

        #expect(!store.isPresented)
        #expect(!store.hasCompletedFirstRequest)
        #expect(!fixture.makeStore().isPresented)
    }

    // MARK: - The practice request

    @MainActor @Test func practiceIsArmedOnlyByOpeningTheSamplePage() {
        let store = OnboardingFixture().makeStore()
        store.updateReadiness(.allReady())
        let input = UUID()

        // An ordinary text submission while setup is open is not the practice request.
        store.beginRequest(inputID: input)
        store.capturedRequest(inputID: input, contextID: "ctx")
        store.receivedReply(contextID: "ctx", text: "hello", createdAt: sampleReplyDate)

        #expect(store.stage == .ready)
        #expect(!store.hasCompletedFirstRequest)
        #expect(store.requestState == .idle)
    }

    @MainActor @Test func onlyTheMatchingRealReplyFinishesPractice() async {
        let fixture = OnboardingFixture()
        let store = fixture.practiceStore()
        let first = UUID()
        store.beginRequest(inputID: first)
        store.capturedRequest(inputID: first, contextID: "ctx-first")
        store.requestAccepted(inputID: first)
        #expect(store.requestState == .waitingForReply)

        // Another conversation's reply, and a reply for a request the user cancelled.
        store.receivedReply(contextID: "someone-else", text: "unrelated", createdAt: sampleReplyDate)
        #expect(store.stage == .practice)
        store.cancelPracticeRequest(inputID: first)
        store.receivedReply(contextID: "ctx-first", text: "late", createdAt: sampleReplyDate)
        #expect(store.stage == .practice)
        #expect(store.requestState == .idle)

        // A blank reply is not a result.
        let second = UUID()
        store.beginRequest(inputID: second)
        store.capturedRequest(inputID: second, contextID: "ctx-second")
        store.receivedReply(contextID: "ctx-second", text: "  \n", createdAt: sampleReplyDate)
        #expect(store.stage == .practice)

        store.receivedReply(contextID: "ctx-second", text: "세 줄 요약", createdAt: sampleReplyDate)
        #expect(store.stage == .reply)
        #expect(store.firstReplyText == "세 줄 요약")
        #expect(store.hasCompletedFirstRequest)
        await store.flushPersistence()
    }

    @MainActor @Test func replyThatBeatsTheTransportAckStaysReceived() {
        let store = OnboardingFixture().practiceStore()
        let input = UUID()
        store.beginRequest(inputID: input)
        store.capturedRequest(inputID: input, contextID: "ctx")

        store.receivedReply(contextID: "ctx", text: "fast", createdAt: sampleReplyDate)
        store.requestAccepted(inputID: input)
        store.requestFailed(inputID: input, message: "late failure")

        #expect(store.stage == .reply)
        #expect(store.requestState == .idle)
        #expect(store.firstReplyText == "fast")
    }

    @MainActor @Test func failedRequestStaysRetryableAndRetryFinishesOnTheSameInput() {
        let store = OnboardingFixture().practiceStore()
        let input = UUID()
        store.beginRequest(inputID: input)
        store.capturedRequest(inputID: input, contextID: "ctx")
        store.requestFailed(inputID: input, message: "offline")

        #expect(store.requestState == .failed("offline"))
        #expect(store.stage == .practice)
        #expect(!store.hasCompletedFirstRequest)

        // The app retries the same request: failed -> preparing -> sending -> waiting.
        store.beginRequest(inputID: input)
        #expect(store.requestState == .preparing)
        store.capturedRequest(inputID: input, contextID: "ctx")
        #expect(store.requestState == .sending)
        store.requestAccepted(inputID: input)
        store.receivedReply(contextID: "ctx", text: "ok", createdAt: sampleReplyDate)
        #expect(store.stage == .reply)
    }

    @MainActor @Test func cancellingTheOnlyRequestReturnsToIdlePractice() {
        let store = OnboardingFixture().practiceStore()
        let input = UUID()
        store.beginRequest(inputID: input)
        store.requestFailed(inputID: input, message: "x")
        store.cancelPracticeRequest(inputID: input)

        #expect(store.requestState == .idle)
        #expect(store.isPracticing)
    }

    // MARK: - Relaunch

    @MainActor @Test func firstReplySurvivesRelaunchAndReopensFromTheConversation() async {
        let fixture = OnboardingFixture()
        let store = fixture.practiceStore()
        let input = UUID()
        store.beginRequest(inputID: input)
        store.capturedRequest(inputID: input, contextID: "ctx")
        store.receivedReply(contextID: "ctx", text: "세 줄 요약", createdAt: sampleReplyDate)
        await store.flushPersistence()
        #expect(store.persistenceFailure == nil)

        let relaunched = fixture.makeStore()
        relaunched.updateReadiness(PickyOnboardingReadiness()) // Permission monitor has not refreshed yet.
        relaunched.updateReadiness(.allReady())
        #expect(relaunched.stage == .reply)
        #expect(relaunched.hasCompletedFirstRequest)
        #expect(relaunched.firstReplyDate == sampleReplyDate)
        #expect(relaunched.firstReplyText == nil)

        relaunched.restoreReply(from: [
            PickyMainAgentMessage(role: .user, text: "요약해줘", createdAt: sampleReplyDate.addingTimeInterval(-5)),
            assistantMessage("다른 답", at: sampleReplyDate.addingTimeInterval(60)),
            assistantMessage("세 줄 요약", at: sampleReplyDate),
        ])
        #expect(relaunched.firstReplyText == "세 줄 요약")

        relaunched.returnToConversation()
        await relaunched.flushPersistence()
        #expect(!fixture.makeStore().isPresented)
    }

    @MainActor @Test func unfinishedPracticeRestoresAsRetryableAndIgnoresOldReplies() async {
        let fixture = OnboardingFixture()
        let store = fixture.practiceStore()
        let input = UUID()
        store.beginRequest(inputID: input)
        store.capturedRequest(inputID: input, contextID: "ctx-before-quit")
        store.requestAccepted(inputID: input)
        await store.flushPersistence()

        let relaunched = fixture.makeStore()
        relaunched.updateReadiness(PickyOnboardingReadiness()) // Permission monitor has not refreshed yet.
        relaunched.updateReadiness(.allReady())
        #expect(relaunched.stage == .practice)
        #expect(relaunched.requestState == .idle)
        #expect(relaunched.isPracticing)

        relaunched.receivedReply(contextID: "ctx-before-quit", text: "old", createdAt: sampleReplyDate)
        #expect(relaunched.stage == .practice)
        #expect(!relaunched.hasCompletedFirstRequest)
    }

    @MainActor @Test func milestonesKeepEveryOtherSetting() async throws {
        let fixture = OnboardingFixture()
        var settings = fixture.settingsStore.load()
        settings.ttsEnabled = false
        settings.appearance = .light
        try fixture.settingsStore.save(settings)

        let store = fixture.makeStore()
        store.updateReadiness(.allReady())
        store.beginPractice()
        await store.flushPersistence()

        let reloaded = fixture.settingsStore.load()
        #expect(reloaded.onboardingProgress.practiceStarted)
        #expect(reloaded.ttsEnabled == false)
        #expect(reloaded.appearance == .light)
    }

    // MARK: - Finished users who lose readiness

    @MainActor @Test func finishedUserSeesOnlyWhatIsMissingAndLeavesWhenItIsBack() async {
        let store = OnboardingFixture().makeStore()
        store.updateReadiness(.allReady())
        store.confirmPermissions()
        store.finishWithoutPractice()
        await store.flushPersistence()
        #expect(!store.isPresented)

        var revoked = PickyOnboardingReadiness.allReady()
        revoked.microphone = false
        store.updateReadiness(revoked)
        #expect(!store.isPresented, "Readiness changes alone never open setup")

        store.requestPresentation()
        #expect(store.isPresented)
        #expect(store.stage == .permissions)
        #expect(store.progress.completion == .skipped)

        store.updateReadiness(.allReady())
        #expect(!store.isPresented)
        #expect(store.stage == .completed)
        #expect(store.progress.completion == .skipped)
    }

    @MainActor @Test func legacyUserWithoutAnAccountGetsTheAccountStepAndCanContinueLater() throws {
        let fixture = OnboardingFixture()
        try fixture.writeLegacySettings()
        let store = fixture.makeStore()
        store.updateReadiness(PickyOnboardingReadiness(modelState: .missing, microphone: true))

        store.requestPresentation()
        #expect(store.isPresented)
        #expect(store.stage == .account)

        store.endRepair()
        #expect(!store.isPresented)
        #expect(store.progress.completion == .legacy)
    }

    // MARK: - Retry from a failed practice

    @MainActor @Test func retryForgetsFailedAttemptsSoOnlyTheNewRequestCanFinishPractice() {
        let store = OnboardingFixture().practiceStore()
        let failed = UUID()
        store.beginRequest(inputID: failed)
        store.capturedRequest(inputID: failed, contextID: "ctx-failed")
        store.requestFailed(inputID: failed, message: "offline")
        #expect(store.requestState == .failed("offline"))

        store.dismissFailedRequests()
        #expect(store.requestState == .idle)
        store.receivedReply(contextID: "ctx-failed", text: "late", createdAt: sampleReplyDate)
        #expect(store.stage == .practice)

        let retried = UUID()
        store.beginRequest(inputID: retried)
        store.capturedRequest(inputID: retried, contextID: "ctx-retried")
        store.receivedReply(contextID: "ctx-retried", text: "ok", createdAt: sampleReplyDate)
        #expect(store.stage == .reply)
    }

    @MainActor @Test func retryKeepsARequestThatIsStillWaitingForItsReply() {
        let store = OnboardingFixture().practiceStore()
        let waiting = UUID()
        store.beginRequest(inputID: waiting)
        store.capturedRequest(inputID: waiting, contextID: "ctx-waiting")
        store.requestAccepted(inputID: waiting)
        let failed = UUID()
        store.beginRequest(inputID: failed)
        store.requestFailed(inputID: failed, message: "x")

        store.dismissFailedRequests()
        #expect(store.requestState == .waitingForReply)
        store.receivedReply(contextID: "ctx-waiting", text: "answer", createdAt: sampleReplyDate)
        #expect(store.stage == .reply)
    }

    // MARK: - Request outcomes seen by the tracker

    @MainActor @Test func aTurnThatEndsWithoutAReplyOffersRecoveryButARealLateReplyStillCounts() {
        let store = OnboardingFixture().practiceStore()
        let tracker = PickyOnboardingRequestTracker(store: store)
        let input = UUID()
        tracker.beginRequest(inputID: input)
        tracker.capturedRequest(inputID: input, contextID: "ctx")
        tracker.requestAccepted(inputID: input)

        tracker.mainTurnSettled(contextID: "someone-else")
        #expect(store.requestState == .waitingForReply)

        tracker.mainTurnSettled(contextID: "ctx")
        guard case .failed(let message) = store.requestState else {
            Issue.record("A settled turn without a reply must not keep waiting")
            return
        }
        #expect(!message.isEmpty)
        #expect(store.stage == .practice)
        #expect(!store.hasCompletedFirstRequest)

        let reply = assistantMessage("Four days in Seoul.", at: sampleReplyDate)
        tracker.receivedReply(PickyQuickReplyEvent(contextId: "ctx", text: reply.text, replyKind: .main), messages: [reply])
        #expect(store.stage == .reply)
    }

    @MainActor @Test func onlyTheSameContextsMainOrTaskReplyCountsAsTheFirstReply() {
        for (kind, counts) in [(PickyQuickReplyKind.taskCompletion, true), (.pickleCompletion, false), (.router, false)] {
            let store = OnboardingFixture().practiceStore()
            let tracker = PickyOnboardingRequestTracker(store: store)
            let input = UUID()
            tracker.beginRequest(inputID: input)
            tracker.capturedRequest(inputID: input, contextID: "ctx")
            let reply = assistantMessage("Result", at: sampleReplyDate)

            tracker.receivedReply(PickyQuickReplyEvent(contextId: "unrelated", text: reply.text, replyKind: kind), messages: [reply])
            #expect(store.stage == .practice)
            tracker.receivedReply(PickyQuickReplyEvent(contextId: "ctx", text: reply.text, replyKind: kind), messages: [])
            #expect(store.stage == .practice, "A reply that is not in the journal is never a result")
            tracker.receivedReply(PickyQuickReplyEvent(contextId: "ctx", text: reply.text, replyKind: kind), messages: [reply])
            #expect((store.stage == .reply) == counts)
        }
    }

    // MARK: - Saving problems

    @MainActor @Test func failedSaveIsReportedWhileSetupKeepsWorking() async throws {
        let fixture = OnboardingFixture()
        try FileManager.default.createDirectory(at: fixture.root, withIntermediateDirectories: true)
        // A file where the settings folder belongs makes every write fail.
        try Data("x".utf8).write(to: fixture.root.appendingPathComponent("Settings"))

        let store = fixture.makeStore()
        store.updateReadiness(.allReady())
        store.beginPractice()
        await store.flushPersistence()

        #expect(store.stage == .practice)
        #expect(store.persistenceFailure != nil)
    }
    @MainActor @Test func failedFinalSaveKeepsSetupOpenUntilRetriedOrAcknowledged() async throws {
        let fixture = OnboardingFixture()
        try FileManager.default.createDirectory(at: fixture.root, withIntermediateDirectories: true)
        let blocker = fixture.root.appendingPathComponent("Settings")
        try Data("x".utf8).write(to: blocker)

        let store = fixture.makeStore()
        store.updateReadiness(.allReady())
        store.confirmPermissions()
        store.finishWithoutPractice()
        await store.flushPersistence()

        #expect(store.persistenceFailure != nil)
        #expect(store.isPresented, "Finishing must not hide a save that failed")
        #expect(store.stage == .completed)

        try FileManager.default.removeItem(at: blocker)
        store.retryPersistence()
        await store.flushPersistence()

        #expect(store.persistenceFailure == nil)
        #expect(!store.isPresented)
        #expect(fixture.settingsStore.load().onboardingProgress.completion == .skipped)
        #expect(!fixture.makeStore().isPresented)
    }

    @MainActor @Test func continuingAfterAFailedSaveClosesSetupWithoutReplayingIt() async throws {
        let fixture = OnboardingFixture()
        try FileManager.default.createDirectory(at: fixture.root, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: fixture.root.appendingPathComponent("Settings"))

        let store = fixture.makeStore()
        store.updateReadiness(.allReady())
        store.confirmPermissions()
        store.finishWithoutPractice()
        await store.flushPersistence()
        store.acknowledgePersistenceFailure()

        #expect(!store.isPresented)
        #expect(store.progress.completion == .skipped)
        #expect(store.persistenceFailure != nil)
    }
}
