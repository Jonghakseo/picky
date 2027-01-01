//
//  PickyFailurePresentationTests.swift
//  PickyTests
//
//  A failed request on every Mac surface: what the user reads, what stays
//  behind "Show details", and how an expired sign-in is renewed in place.
//

import Foundation
import Testing
@testable import Picky

private let repositoryRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()

private func contract<T: Decodable>(_ path: String, as type: T.Type) throws -> T {
    try JSONDecoder.pickyAgentProtocolDecoder().decode(type, from: Data(contentsOf: repositoryRoot.appendingPathComponent(path)))
}

private func quickReply(_ name: String) throws -> PickyQuickReplyEvent {
    let envelope = try contract("contracts/protocol/\(name)", as: PickyEventEnvelope.self)
    guard case .quickReply(let reply) = envelope.event else { throw CocoaError(.coderInvalidValue) }
    return reply
}

private let expired = PickyMessagePresentation(
    code: .providerSignInRequired,
    params: PickyMessagePresentationParams(provider: "anthropic", cause: "expired", accountId: "acc-1", accountLabel: "me@example.com")
)
private let claude = PickySignInTarget(provider: .anthropic, accountID: "acc-1")

private func errorMessage(_ presentation: PickyMessagePresentation?, raw: String = "raw", at date: Date = Date(timeIntervalSince1970: 1_000)) -> PickySessionMessage {
    PickySessionMessage(id: "m-error", kind: .agentError, createdAt: date, originatedBy: nil, text: nil, question: nil, cancelledAt: nil,
                        activitySnapshot: nil, errorContext: nil, errorMessage: raw, presentation: presentation)
}

private func failedSession(_ id: String, presentation: PickyMessagePresentation?, summary: String) -> PickySessionCard {
    PickySessionCard(session: PickyAgentSession(
        id: id, title: id, status: .failed, createdAt: Date(), updatedAt: Date(), lastSummary: summary,
        logs: [], tools: [], artifacts: [], changedFiles: [], messages: [errorMessage(presentation, raw: summary)]
    ))
}

@MainActor
@Suite(.serialized)
struct PickyFailurePresentationTests {
    // MARK: What the user reads

    @Test func expiredSignInNamesTheAccountAndNeverShowsOrSpeaksTheRawError() throws {
        let reply = try quickReply("quick-reply-provider-sign-in-required.event.json")
        #expect(reply.text.contains("at postJson"))
        #expect(reply.presentation?.signInTarget == claude)
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            // The cursor bubble and speech both use this text.
            #expect(reply.displayText == "Claude(me@example.com) 로그인이 만료돼 요청을 처리하지 못했어요. 다시 로그인하면 이어서 할 수 있어요.")
        }
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            #expect(reply.displayText == "Your Claude (me@example.com) sign-in has expired, so this request couldn’t be completed. Sign in again and you can continue.")
        }
    }

    @Test func aFailureKeepsTheProvidersLineApartFromTheSpokenSentence() throws {
        let reply = try quickReply("quick-reply-request-failed.event.json")
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            #expect(reply.displayText == "AI 계정의 사용 한도에 도달했어요. 한도가 초기화된 뒤 이어가거나 다른 모델을 골라 주세요.")
            #expect(reply.presentation?.failureExplanation == "오류 메시지: Your limit resets at 3pm.")
        }
    }

    @Test func everyReasonHasASentenceInBothLanguages() {
        for choice in [PickyLanguage.korean, .english] {
            LocaleManager.shared.withTemporaryChoiceForTesting(choice) {
                for reason in PickyRequestFailureReason.allCases {
                    #expect(!reason.sentence.hasPrefix("failure."), "\(reason)")
                }
            }
        }
    }

    @Test func aReasonFromANewerDaemonStillReadsAsAFailure() throws {
        let json = #"{"code":"requestFailed","params":{"reason":"somethingNew"}}"#
        let presentation = try JSONDecoder().decode(PickyMessagePresentation.self, from: Data(json.utf8))
        #expect(presentation.failureSentence == PickyRequestFailureReason.unknown.sentence)
    }

    @Test func aProviderPickyCannotSignInToOffersNoSignIn() {
        let copilot = PickyMessagePresentation(code: .providerSignInRequired, params: PickyMessagePresentationParams(provider: "github-copilot", cause: "expired"))
        #expect(copilot.signInTarget == nil)
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            #expect(copilot.failureSentence?.contains("Picky can’t sign in to this account again") == true)
        }
    }

    // MARK: Text without a code

    @Test func errorTextFollowsTheSharedContract() throws {
        struct Cases: Decodable { let shown: [String]; let shortened: [String: String]; let hidden: [String] }
        let cases = try contract("contracts/errors/presentable-error-text.json", as: Cases.self)
        for text in cases.shown { #expect(PickyErrorText.presentable(text) == text) }
        for (text, short) in cases.shortened { #expect(PickyErrorText.presentable(text) == short) }
        for text in cases.hidden { #expect(PickyErrorText.presentable(text) == nil, "\(text)") }
    }

    @Test(arguments: ["\n", " ", "<a", "{"])
    func aHugeProviderPageDoesNotHoldTheMainThread(unit: String) {
        let text = String(repeating: unit, count: 200_000)
        let elapsed = ContinuousClock().measure { _ = PickyErrorText.presentable("x" + text + "x") }
        #expect(elapsed < .seconds(1))
    }

    @Test func aRefusedCommandArrivesReadyToShow() throws {
        let decode = { (message: String) in
            try JSONDecoder().decode(PickyErrorEvent.self, from: JSONEncoder().encode(["code": "x", "message": message, "commandId": "c"]))
        }
        #expect(try decode("Session not found").message == "Session not found")
        let stack = try decode("boom\n    at run (/Applications/Picky.app/Contents/Resources/agentd/dist/index.js:1:2)")
        #expect(stack.message == PickyRequestFailureReason.unknown.sentence)
        #expect(PickyCommandRejection(event: stack).localizedDescription == stack.message)
    }

    @Test func aDaemonResultsErrorIsReadyToShowAndStaysOptional() throws {
        let decode = { (json: String) in try JSONDecoder().decode(PickyHubStatisticsResultEvent.self, from: Data(json.utf8)).errorMessage }
        #expect(try decode(#"{"commandId":"c","ok":true}"#) == nil)
        #expect(try decode(#"{"commandId":"c","ok":true,"errorMessage":null}"#) == nil)
        #expect(try decode(#"{"commandId":"c","ok":false,"errorMessage":"Disk is full"}"#) == "Disk is full")
        #expect(try decode(#"{"commandId":"c","ok":false,"errorMessage":"<html>502</html>"}"#) == PickyRequestFailureReason.unknown.sentence)
    }

    // MARK: Cards and notifications

    @Test func anErrorFromAnEarlierFailureDoesNotSpeakForThisOne() {
        var card = failedSession("s1", presentation: expired, summary: "OAuth refresh failed")
        card.lastSummary = "Compaction could not finish"
        #expect(card.failurePresentation == nil)
        #expect(card.displayedSummary == "Compaction could not finish")
    }

    @Test func aFailedPicklesCardAndNotificationUseTheSentence() {
        let raw = "OAuth refresh failed for anthropic: url=https://x.test; stack=Error"
        let card = failedSession("s1", presentation: expired, summary: raw)
        #expect(card.displayedSummary == expired.failureSentence)
        #expect(PickyHubPickleCardModel.make(sessionID: "s1", fallbackTitle: "", card: card).summary == expired.failureSentence)
        #expect(failedSession("s2", presentation: nil, summary: raw).displayedSummary == PickyRequestFailureReason.unknown.sentence)
        #expect(failedSession("s3", presentation: nil, summary: "Bash failed: exit 2").displayedSummary == "Bash failed: exit 2")
    }

    @Test func picklesThatExpireTogetherNotifyOnce() {
        final class Center: PickyNotificationDelivering {
            var bodies: [String] = []
            func deliver(title: String, body: String, identifier: String) { bodies.append(body) }
        }
        final class Preferences: PickyNotificationPreferencesProviding {
            var notificationPreferences = PickyNotificationPreferences(
                notifyMainOnCompletionForNewPickles: false, notifyMacOSOnCompletionForNewPickles: false, notifyOnFailed: true, notifyOnWaitingForInput: false)
        }
        let center = Center()
        let preferences = Preferences()
        var now = Date(timeIntervalSince1970: 0)
        let controller = PickySessionNotificationController(
            notificationCenter: center, isConversationCardVisible: { _ in false }, preferencesProvider: preferences, now: { now })

        for id in ["a", "b", "c"] { controller.deliverIfNeeded(for: failedSession(id, presentation: expired, summary: "raw")) }
        #expect(center.bodies == [expired.failureSentence])

        // Another cause is its own alert, and the same account expiring much later is news again.
        let offline = PickyMessagePresentation(code: .requestFailed, params: PickyMessagePresentationParams(reason: .offline))
        controller.deliverIfNeeded(for: failedSession("d", presentation: offline, summary: "raw"))
        now += 3_600
        controller.deliverIfNeeded(for: failedSession("e", presentation: expired, summary: "raw"))
        #expect(center.bodies.count == 3)
    }

    // MARK: Signing in again

    @Test func signingInRenewsTheExpiredAccountAndOffersToContinue() async {
        let runner = SignInRunner()
        let recovery = PickySignInRecovery(now: { Date(timeIntervalSince1970: 2_000) })
        var accountsChanged = 0
        recovery.configure(runner: runner) { accountsChanged += 1 }
        let bubble = { PickyErrorBubbleView(message: errorMessage(expired), onRetry: {}, signInTarget: claude, recovery: recovery) }

        let labels = { bubble().recoveryChips.map(\.labelKey) }

        #expect(labels() == ["hud.error.signInAgain", "hud.error.continue"])
        recovery.signIn(claude)
        await settle { runner.pending.count == 1 }
        #expect(runner.requests == [claude])
        // Continuing now would only fail again.
        #expect(labels() == ["hud.error.signIn.cancel"])

        runner.finish(signedIn: "acc-1")
        await settle { bubble().signInPhase == .signedIn }
        #expect(labels() == ["hud.error.continue"])
        #expect(accountsChanged == 1)
        // The account expired once more after that sign-in, so the newer failure asks again.
        #expect(recovery.phase(for: claude, failedAt: Date(timeIntervalSince1970: 3_000)) == .idle)
    }

    @Test func conversationsThatFailTogetherShareOneSignIn() async {
        let runner = SignInRunner()
        let recovery = PickySignInRecovery()
        recovery.configure(runner: runner) {}

        for _ in 0..<3 { recovery.signIn(claude) }
        await settle { runner.pending.count == 1 }
        #expect(runner.requests == [claude])

        runner.finish(signedIn: "acc-1")
        await settle { recovery.phase(for: claude, failedAt: .distantPast) == .signedIn }
    }

    @Test func askingForAnotherAccountReplacesTheSignInThatWaits() async {
        let runner = SignInRunner()
        let recovery = PickySignInRecovery()
        recovery.configure(runner: runner) {}
        let other = PickySignInTarget(provider: .anthropic, accountID: "acc-2")
        recovery.signIn(claude)
        await settle { runner.pending.count == 1 }

        recovery.signIn(other)
        await settle { runner.pending.count == 2 }

        #expect(runner.cancelled == [.anthropic])
        #expect(recovery.phase(for: claude, failedAt: .distantPast) == .idle)
        #expect(recovery.phase(for: other, failedAt: .distantPast) == .waiting)
        // Settings takes the provider over the same way.
        recovery.yield(.anthropic)
        #expect(recovery.phase(for: other, failedAt: .distantPast) == .idle)
    }

    @Test func aStoredSignInCountsEvenWhenADaemonDidNotConfirmIt() async {
        let runner = SignInRunner()
        let recovery = PickySignInRecovery()
        var accountsChanged = 0
        recovery.configure(runner: runner) { accountsChanged += 1 }
        recovery.signIn(claude)
        await settle { runner.pending.count == 1 }

        runner.pending.removeFirst().resume(throwing: PickyPiOAuthReloadError(
            status: .init(configured: true, signIn: .init(accountId: "acc-1", outcome: .refreshed)), underlying: PickyPiOAuthLoginError.timedOut))

        await settle { recovery.phase(for: claude, failedAt: .distantPast) == .signedIn }
        #expect(accountsChanged == 1)
    }

    @Test func aSignInNobodyFinishesEndsByItself() async throws {
        let runner = SignInRunner()
        let recovery = PickySignInRecovery(timeout: .milliseconds(20))
        recovery.configure(runner: runner) {}
        recovery.signIn(claude)
        for _ in 0..<200 where recovery.phase(for: claude, failedAt: .distantPast) != .failed { try await Task.sleep(for: .milliseconds(10)) }
        #expect(recovery.phase(for: claude, failedAt: .distantPast) == .failed)
        #expect(runner.cancelled == [.anthropic])
    }

    @Test func aCancelledOrFailedSignInCanBeTriedAgain() async {
        let runner = SignInRunner()
        let recovery = PickySignInRecovery()
        recovery.configure(runner: runner) { Issue.record("no account changed") }

        recovery.signIn(claude)
        await settle { runner.pending.count == 1 }
        recovery.cancel(claude)
        #expect(runner.cancelled == [.anthropic])
        #expect(recovery.phase(for: claude, failedAt: .distantPast) == .idle)

        recovery.signIn(claude)
        await settle { runner.pending.count == 2 }
        // The cancelled attempt answers late and must not decide the new one.
        runner.fail()
        await Task.yield()
        #expect(recovery.phase(for: claude, failedAt: .distantPast) == .waiting)
        runner.fail()
        await settle { recovery.phase(for: claude, failedAt: .distantPast) == .failed }

        recovery.signIn(claude)
        await settle { runner.requests.count == 3 }
    }

    @Test func aResultFromBeforeTheFailureIsNotShownForIt() async {
        let runner = SignInRunner()
        let recovery = PickySignInRecovery(now: { Date(timeIntervalSince1970: 2_000) })
        recovery.configure(runner: runner) {}
        for finish in [{ runner.fail() }, { runner.finish(signedIn: "acc-2") }] {
            recovery.signIn(claude)
            await settle { runner.pending.count == 1 }
            finish()
            await settle { recovery.phase(for: claude, failedAt: Date(timeIntervalSince1970: 1_000)) != .waiting }
            #expect(recovery.phase(for: claude, failedAt: Date(timeIntervalSince1970: 1_000)) != .idle)
            #expect(recovery.phase(for: claude, failedAt: Date(timeIntervalSince1970: 3_000)) == .idle)
        }
    }

    @Test func signingInFromTheFailureTakesOverTheSignInSettingsStarted() async {
        let runner = SignInRunner()
        let settingsRunner = SignInRunner()
        let recovery = PickySignInRecovery()
        recovery.configure(runner: runner) {}
        let settings = PickyPiOAuthLoginController(runner: settingsRunner, recovery: recovery)
        settings.signIn(provider: .anthropic)
        await settle { settingsRunner.pending.count == 1 }

        recovery.signIn(claude)
        await settle { runner.pending.count == 1 }

        #expect(settingsRunner.cancelled == [.anthropic])
        #expect(settings.status(for: .anthropic) != .signingIn)
        #expect(recovery.phase(for: claude, failedAt: .distantPast) == .waiting)
        settingsRunner.fail()
        runner.finish(signedIn: "acc-1")
        await settle { recovery.phase(for: claude, failedAt: .distantPast) == .signedIn }
        // A settings sign-in that is over is left alone.
        recovery.signIn(claude)
        #expect(settingsRunner.cancelled == [.anthropic])
    }

    @Test func signingInToAnotherAccountDoesNotCountAsRenewingTheExpiredOne() async {
        let runner = SignInRunner()
        let recovery = PickySignInRecovery()
        recovery.configure(runner: runner) {}
        recovery.signIn(claude)
        await settle { runner.pending.count == 1 }

        runner.finish(signedIn: "acc-2")

        await settle { recovery.phase(for: claude, failedAt: .distantPast) == .otherAccount("other@example.com") }
        #expect(PickyMainFailureAction.actions(for: expired, phase: .otherAccount("x"), lastRequest: nil) == [.signIn(claude), .continueTurn])
    }

    // MARK: The main conversation

    @Test func theMainConversationResendsOnlyWhatWasNeverDelivered() {
        let refused = PickyMessagePresentation(code: .providerAuthRequired)
        let request = PickyMainAgentMessage(role: .user, text: "hi", createdAt: Date(timeIntervalSince1970: 1))
        let answer = PickyMainAgentMessage(role: .assistant, text: "done", createdAt: Date(timeIntervalSince1970: 2))
        let failure = PickyMainAgentMessage(role: .assistant, text: "raw", createdAt: Date(timeIntervalSince1970: 3), presentation: refused)
        #expect([request, failure].failedRequest == request)
        // A Pickle's report failed: the older request was answered and must not run again.
        #expect([request, answer, failure].failedRequest == nil)

        let actions = { PickyMainFailureAction.actions(for: $0, phase: $1, lastRequest: $2) }
        #expect(actions(refused, .idle, request) == [.connectAccount, .resend(request)])
        #expect(actions(refused, .idle, nil) == [.connectAccount])
        #expect(actions(expired, .idle, request) == [.signIn(claude), .continueTurn])
        #expect(actions(expired, .waiting, request) == [.cancelSignIn(claude)])
        #expect(actions(expired, .signedIn, request) == [.continueTurn])
        #expect(actions(nil, .idle, request).isEmpty)
    }

    private func settle(_ condition: @MainActor () -> Bool) async {
        for _ in 0..<500 {
            if condition() { return }
            await Task.yield()
        }
        Issue.record("Condition was not reached")
    }
}

/// Answers sign-ins when the test says so; no browser, no daemon, no stored account.
@MainActor
private final class SignInRunner: PickyPiOAuthLoginRunning {
    var requests: [PickySignInTarget] = []
    var cancelled: [PickyPiOAuthLoginProvider] = []
    var pending: [CheckedContinuation<PickyPiOAuthLoginAuthStatus, Error>] = []

    func signIn(provider: PickyPiOAuthLoginProvider, method: PickyPiOAuthLoginMethod, accountID: String?,
                onDeviceCode: @escaping @MainActor (PickyPiOAuthDeviceCode) -> Void) async throws -> PickyPiOAuthLoginAuthStatus {
        requests.append(PickySignInTarget(provider: provider, accountID: accountID))
        return try await withCheckedThrowingContinuation { pending.append($0) }
    }

    func finish(signedIn accountID: String) {
        pending.removeFirst().resume(returning: PickyPiOAuthLoginAuthStatus(
            configured: true, source: "stored",
            accounts: [PickyPiOAuthAccount(id: "acc-1", label: "me@example.com", active: true), PickyPiOAuthAccount(id: "acc-2", label: "other@example.com", active: false)],
            signIn: PickyPiOAuthSignInResult(accountId: accountID, outcome: .refreshed)
        ))
    }

    func fail() { pending.removeFirst().resume(throwing: PickyPiOAuthLoginError.timedOut) }

    func signIn(provider: PickyPiOAuthLoginProvider, method: PickyPiOAuthLoginMethod,
                onDeviceCode: @escaping @MainActor (PickyPiOAuthDeviceCode) -> Void) async throws -> PickyPiOAuthLoginAuthStatus {
        try await signIn(provider: provider, method: method, accountID: nil, onDeviceCode: onDeviceCode)
    }
    func authStatus(for provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus { .init(configured: true) }
    func signOut(provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus { .init(configured: false) }
    func cancel(provider: PickyPiOAuthLoginProvider) { cancelled.append(provider) }
}
