//
//  PickyHubGithubCardPresentationTests.swift
//  PickyTests
//
//  What the Hub's GitHub card shows for each state the Host reports: the one status line, the buttons, whether the
//  "PR 따라가기" switch is there, and what a failure code says. Text is not pinned (it is localized); the structure
//  and the choice of message are.
//

import Foundation
import Testing
@testable import Picky

struct PickyHubGithubCardPresentationTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let utc = TimeZone(identifier: "UTC")!

    private func make(
        _ update: PickyGithubConnectorUpdate?,
        commandError: PickyGithubCommandError? = nil,
        watchingOverride: Bool? = nil
    ) -> PickyGithubCardPresentation {
        .make(update: update, commandError: commandError, watchingOverride: watchingOverride, now: now, locale: Locale(identifier: "en_US_POSIX"), timeZone: utc)
    }

    private func update(
        _ state: PickyGithubConnectorState,
        login: String? = nil,
        tool: PickyGithubTool? = nil,
        install: PickyGithubInstallProgress? = nil,
        session: PickyGithubLoginSession? = nil,
        failure: PickyGithubFailure? = nil,
        throttledUntil: Date? = nil,
        throttleMode: PickyGithubThrottleMode? = nil,
        accountChanged: PickyGithubAccountChange? = nil,
        watching: Bool = true
    ) -> PickyGithubConnectorUpdate {
        PickyGithubConnectorUpdate(
            revision: 1, state: state, login: login, tool: tool, install: install,
            loginSession: session, failure: failure, throttledUntil: throttledUntil, throttleMode: throttleMode,
            accountChanged: accountChanged, watching: watching
        )
    }

    private func actions(_ presentation: PickyGithubCardPresentation) -> [PickyGithubCardPresentation.Action] {
        presentation.actions.map(\.action)
    }

    // MARK: - Every state offers one thing to do

    @Test func beforeTheHostHasSaidAnythingTheCardOnlyChecks() {
        for presentation in [make(nil), make(update(.checking))] {
            #expect(presentation.actions.isEmpty)
            #expect(presentation.watching == nil)
            #expect(presentation.statusLine?.tone == .neutral)
        }
    }

    @Test func withoutGhTheCardOffersToSetItUp() {
        let card = make(update(.notInstalled))
        #expect(actions(card) == [.prepare])
        #expect(card.toolLine == nil)
        #expect(card.watching == nil)
    }

    @Test func whileDownloadingTheCardShowsProgressAndCancel() throws {
        let card = make(update(.installing, install: .init(phase: .downloading, receivedBytes: 5_000_000, totalBytes: 20_000_000)))
        #expect(actions(card) == [.prepare, .cancelInstall])
        #expect(card.actions[0].isBusy)
        #expect(card.actions[1].isBusy == false)
        #expect(try #require(card.install?.fraction) == 0.25)
    }

    @Test func aDownloadWithoutATotalOrInAnotherPhaseShowsNoFraction() {
        let unknownTotal = make(update(.installing, install: .init(phase: .downloading, receivedBytes: 1_000)))
        let verifying = make(update(.installing, install: .init(phase: .verifying, receivedBytes: 14_000_000)))
        let beforeProgress = make(update(.installing))
        #expect(unknownTotal.install?.fraction == nil)
        #expect(verifying.install?.fraction == nil)
        #expect(beforeProgress.install?.fraction == nil)
        #expect(verifying.install?.text != unknownTotal.install?.text)
    }

    @Test func aFailedInstallOffersARetry() {
        let card = make(update(.installFailed, failure: .init(kind: .install, code: .checksumMismatch)))
        #expect(actions(card) == [.retryInstall])
        #expect(card.statusLine?.tone == .error)
    }

    @Test func signedOutOffersTheLoginAndNamesTheGhItWillUse() {
        let card = make(update(.signedOut, tool: .init(source: .homebrew, version: "2.99.0")))
        #expect(actions(card) == [.login])
        #expect(card.toolLine?.contains("2.99.0") == true)
        #expect(card.toolLine?.contains("Homebrew") == true || card.toolLine?.contains("homebrew") == true)
    }

    @Test func aFailedLoginExplainsItAndStillOffersTheLogin() {
        let timedOut = make(update(.signedOut, failure: .init(kind: .login, code: .loginTimedOut)))
        let failed = make(update(.signedOut, failure: .init(kind: .login, code: .loginFailed)))
        #expect(actions(timedOut) == [.login])
        #expect(timedOut.statusLine?.tone == .error)
        #expect(failed.statusLine?.tone == .error)
        #expect(timedOut.statusLine?.message != failed.statusLine?.message)
    }

    @Test func missingScopesOffersToAddThemAndNamesTheAccount() {
        let card = make(update(.missingScopes, login: "octocat", tool: .init(source: .homebrew, version: "2.99.0")))
        #expect(actions(card) == [.addScopes])
        #expect(card.statusLine?.tone == .warning)
        #expect(card.statusLine?.message.contains("octocat") == true)
        #expect(card.stateLabel?.tone == .warning)
    }

    @Test func connectedShowsTheAccountTheSwitchAndNoButton() {
        let card = make(update(.connected, login: "octocat", tool: .init(source: .picky, version: "2.103.3"), watching: false))
        #expect(card.actions.isEmpty)
        #expect(card.stateLabel?.text == "@octocat")
        #expect(card.stateLabel?.tone == .success)
        #expect(card.watching == false)
        #expect(card.statusLine == nil)
    }

    @Test func theSwitchShowsTheChoiceTheHostHasNotConfirmedYet() {
        let card = make(update(.connected, login: "octocat", watching: true), watchingOverride: false)
        #expect(card.watching == false)
    }

    @Test func theSwitchIsOnlyOnAConnectedCard() {
        let states: [PickyGithubConnectorState] = [.checking, .notInstalled, .installing, .installFailed, .signedOut, .signingIn, .missingScopes, .statusFailed]
        for state in states {
            #expect(make(update(state), watchingOverride: true).watching == nil, "\(state)")
        }
    }

    @Test func anUnreadableStatusOffersACheckAndSaysWhichProblem() {
        let old = make(update(.statusFailed, tool: .init(source: .path), failure: .init(kind: .status, code: .toolTooOld)))
        let unreadable = make(update(.statusFailed, tool: .init(source: .path), failure: .init(kind: .status, code: .statusFailed)))
        #expect(actions(old) == [.recheck])
        #expect(old.statusLine?.message != unreadable.statusLine?.message)
    }

    // MARK: - The code panel

    @Test func theLoginShowsTheCodeAndCopyAndOpenOnceGhPrintedIt() {
        let expires = now.addingTimeInterval(252)
        let session = PickyGithubLoginSession(purpose: .login, code: "ABCD-1234", url: URL(string: "https://github.com/login/device"), expiresAt: expires)
        let card = make(update(.signingIn, session: session))
        #expect(card.codePanel == .init(purpose: .login, code: "ABCD-1234", expiresAt: expires))
        #expect(actions(card) == [.copyCodeAndOpen, .cancelLogin])
        #expect(card.actions[0].isEnabled)
        #expect(PickyGithubCardPresentation.remainingText(until: expires, now: now) == "4:12")
    }

    @Test func beforeGhPrintsTheCodeTheButtonWaitsButCancelStaysAvailable() {
        let card = make(update(.signingIn, session: .init(purpose: .login, expiresAt: now.addingTimeInterval(300))))
        #expect(card.codePanel?.code == nil)
        #expect(card.actions.map(\.isEnabled) == [false, true])
    }

    @Test func theRemainingTimeNeverGoesBelowZero() {
        #expect(PickyGithubCardPresentation.remainingText(until: now.addingTimeInterval(-30), now: now) == "0:00")
        #expect(PickyGithubCardPresentation.remainingText(until: now.addingTimeInterval(65), now: now) == "1:05")
    }

    @Test func onlyGithubsOwnHttpsPageCanBeOpened() {
        func session(_ url: String?) -> PickyGithubLoginSession {
            PickyGithubLoginSession(purpose: .login, code: "A", url: url.flatMap(URL.init(string:)), expiresAt: now)
        }
        #expect(PickyGithubCardPresentation.deviceURL(session("https://github.com/login/device")) != nil)
        #expect(PickyGithubCardPresentation.deviceURL(session("http://github.com/login/device")) == nil)
        #expect(PickyGithubCardPresentation.deviceURL(session("https://github.com.evil.example/login/device")) == nil)
        #expect(PickyGithubCardPresentation.deviceURL(session("https://example.com/")) == nil)
        #expect(PickyGithubCardPresentation.deviceURL(session(nil)) == nil)
        #expect(PickyGithubCardPresentation.deviceURL(nil) == nil)
    }

    @Test func addingScopesIsLabelledAsSuchWhileItRuns() {
        let login = make(update(.signingIn, session: .init(purpose: .login, code: "A", expiresAt: now)))
        let scopes = make(update(.signingIn, session: .init(purpose: .scopes, code: "A", expiresAt: now)))
        #expect(login.stateLabel?.text != scopes.stateLabel?.text)
    }

    // MARK: - Throttle notice and failures

    @Test func theThrottleNoticeShowsUntilTheWaitEnds() {
        let during = make(update(.connected, login: "octocat", throttledUntil: now.addingTimeInterval(600)))
        let after = make(update(.connected, login: "octocat", throttledUntil: now.addingTimeInterval(-1)))
        #expect(during.statusLine?.tone == .neutral)
        #expect(during.statusLine?.message.contains("8:10") == true, "the time the Host looks again, in the given time zone")
        #expect(after.statusLine == nil)
    }

    @Test func theCardSaysWhetherChecksAreSlowerOrStoppedAndShowsTheNewAccountOnce() {
        let until = now.addingTimeInterval(600)
        let slow = make(update(.connected, login: "octocat", throttledUntil: until, throttleMode: .slow))
        let stopped = make(update(.connected, login: "octocat", throttledUntil: until, throttleMode: .stopped))
        let older = make(update(.connected, login: "octocat", throttledUntil: until))
        #expect(slow.statusLine?.message != stopped.statusLine?.message)
        #expect(stopped.statusLine?.message.contains("8:10") == true)
        // A Host that does not say which is read as the slower one.
        #expect(older.statusLine?.message == slow.statusLine?.message)

        // The one line: a slowed watch gives way to the account note, a stopped one does not (nothing is read until it ends).
        let change = PickyGithubAccountChange(from: "Jonghakseo", to: "orbitlab-dev")
        let changed = make(update(.connected, login: "orbitlab-dev", throttledUntil: until, throttleMode: .slow, accountChanged: change))
        #expect(changed.statusLine?.message.contains("@Jonghakseo") == true && changed.statusLine?.message.contains("@orbitlab-dev") == true)
        let changedAndStopped = make(update(.connected, login: "orbitlab-dev", throttledUntil: until, throttleMode: .stopped, accountChanged: change))
        #expect(changedAndStopped.statusLine?.message == stopped.statusLine?.message)
        let changedOnly = make(update(.connected, login: "orbitlab-dev", accountChanged: change))
        #expect(changedOnly.statusLine?.message.contains("@orbitlab-dev") == true)
        // A refused command is more urgent than a notice about the account.
        let refused = make(update(.connected, login: "orbitlab-dev", accountChanged: .init(from: "a", to: "b")), commandError: .busy)
        #expect(refused.statusLine?.message == PickyGithubCardPresentation.message(for: .busy))
    }

    @Test func eachFailureCodeGetsItsOwnSentenceExceptTheTwoVerificationOnes() {
        let kinds: [(PickyGithubFailure.Code, PickyGithubFailure.Kind)] = [
            (.unsupportedPlatform, .install), (.downloadFailed, .install), (.checksumMismatch, .install), (.signatureInvalid, .install),
            (.extractFailed, .install), (.installFailed, .install), (.loginFailed, .login), (.loginTimedOut, .login),
            (.toolTooOld, .status), (.statusFailed, .status),
        ]
        var messages: [PickyGithubFailure.Code: String] = [:]
        for (code, kind) in kinds {
            messages[code] = PickyGithubCardPresentation.failureMessage(.init(kind: kind, code: code), fallbackKind: kind)
        }
        #expect(messages[.checksumMismatch] == messages[.signatureInvalid])
        var distinct = messages
        distinct[.signatureInvalid] = nil
        #expect(Set(distinct.values).count == distinct.count, "two codes share a sentence")
        for (code, message) in messages { #expect(!message.isEmpty && !message.hasPrefix("hub.github."), "\(code)") }
    }

    @Test func aRefusedCommandShowsAnErrorInsteadOfTheUsualLine() {
        let card = make(update(.signedOut), commandError: .busy)
        #expect(card.statusLine?.tone == .error)
        #expect(card.statusLine?.message == PickyGithubCardPresentation.message(for: .busy))
        #expect(PickyGithubCommandError(hostCode: "githubBusy") == .busy)
        #expect(PickyGithubCommandError(hostCode: "githubNotSignedIn") == .notSignedIn)
        #expect(PickyGithubCommandError(hostCode: "githubToolMissing") == .toolMissing)
        #expect(PickyGithubCommandError(hostCode: "githubUnavailable") == .other)
    }
}
