//
//  PickyGithubConnectorStoreTests.swift
//  PickyTests
//
//  How the app's GitHub store follows the Host's connector state and sends the card's commands: the state it draws,
//  the switch that moves at once and goes back when the Host refuses, stale and restarted Hosts, and the one place the
//  browser opens.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyGithubConnectorStoreTests {
    private final class Recorder {
        var sent: [PickyCommandEnvelope] = []
        var logs: [String] = []
        var copied: [String] = []
        var opened: [URL] = []
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        var failSend = false
    }

    private func makeStore(_ recorder: Recorder) -> PickyGithubConnectorStore {
        PickyGithubConnectorStore(environment: .init(
            send: { command in
                if recorder.failSend { throw CocoaError(.fileWriteUnknown) }
                recorder.sent.append(command)
            },
            log: { recorder.logs.append($0) },
            now: { recorder.now },
            openURL: { recorder.opened.append($0) },
            copyToPasteboard: { recorder.copied.append($0) }
        ))
    }

    private func update(_ revision: Int, _ state: PickyGithubConnectorState, login: String? = nil, watching: Bool = true, session: PickyGithubLoginSession? = nil) -> PickyGithubConnectorUpdate {
        PickyGithubConnectorUpdate(revision: revision, state: state, login: login, loginSession: session, watching: watching)
    }

    @Test func theCardDrawsTheStateTheHostSent() {
        let store = makeStore(Recorder())
        #expect(store.update == nil)
        store.apply(update(1, .connected, login: "octocat"))
        #expect(store.connectedLogin == "octocat")
        #expect(store.presentation(now: Date()).stateLabel?.text == "@octocat")
    }

    @Test func anOlderStateDoesNotReplaceANewerOne() {
        let store = makeStore(Recorder())
        store.apply(update(5, .connected, login: "octocat"))
        store.apply(update(4, .signedOut))
        #expect(store.update?.state == .connected)
    }

    @Test func aRestartedHostCountsFromZeroAgain() {
        let store = makeStore(Recorder())
        store.apply(update(9, .connected, login: "octocat"))
        store.connectionChanged()
        #expect(store.update == nil)
        store.apply(update(1, .signedOut))
        #expect(store.update?.state == .signedOut)
    }

    @Test func theSwitchMovesAtOnceAndTheHostsStateConfirmsIt() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.apply(update(1, .connected, login: "octocat", watching: true))
        store.setWatching(false)
        #expect(store.isWatching == false)
        await store.settleForTesting()
        #expect(recorder.sent.map(\.type) == [.githubSetWatching])
        #expect(recorder.sent.first?.enabled == false)
        // An unrelated update sent before the Host handled the choice does not flip it back.
        store.apply(update(2, .connected, login: "octocat", watching: true))
        #expect(store.isWatching == false)
        store.apply(update(3, .connected, login: "octocat", watching: false))
        #expect(store.pendingWatching == nil)
        #expect(store.isWatching == false)
    }

    @Test func aRefusedSwitchGoesBackAndTheCardSaysSo() async throws {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.apply(update(1, .connected, login: "octocat", watching: true))
        store.setWatching(false)
        await store.settleForTesting()
        let id = try #require(recorder.sent.first?.id)
        #expect(store.handleError(commandID: id, code: "githubUnavailable", message: "x"))
        #expect(store.isWatching == true)
        #expect(store.commandError == .other)
        // The next state clears the notice.
        store.apply(update(2, .connected, login: "octocat", watching: true))
        #expect(store.commandError == nil)
    }

    @Test func anErrorForAnotherCommandIsLeftToItsOwner() {
        let store = makeStore(Recorder())
        #expect(store.handleError(commandID: "reminder-cmd-1", code: "x", message: "x") == false)
        #expect(store.handleError(commandID: nil, code: "x", message: "x") == false)
        #expect(store.commandError == nil)
    }

    @Test func aSwitchThatCouldNotBeSentGoesBackAndSaysSo() async {
        let recorder = Recorder()
        recorder.failSend = true
        let store = makeStore(recorder)
        store.apply(update(1, .connected, login: "octocat", watching: true))
        store.setWatching(false)
        await store.settleForTesting()
        // The failure is reported on the main actor after the send task ends.
        for _ in 0..<50 where store.commandError == nil { await Task.yield() }
        #expect(store.isWatching == true)
        #expect(store.commandError == .other)
    }

    @Test func theButtonsSendTheirCommands() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.install(); store.cancelInstall(); store.login(); store.cancelLogin(); store.addScopes()
        await store.settleForTesting()
        #expect(recorder.sent.map(\.type) == [.githubInstall, .githubCancelInstall, .githubLogin, .githubCancelLogin, .githubAddScopes])
        #expect(recorder.sent.allSatisfy { PickyGithubCommandID.owns($0.id) })
    }

    @Test func lookingAgainIsRateLimitedAndSkippedWhileSomethingIsRunning() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.refresh()
        store.refresh()
        recorder.now.addTimeInterval(1)
        store.refresh()
        await store.settleForTesting()
        #expect(recorder.sent.count == 1, "calls within the interval collapse")
        #expect(recorder.sent.first?.refresh == true)
        recorder.now.addTimeInterval(10)
        store.apply(update(1, .installing))
        store.refresh()
        await store.settleForTesting()
        #expect(recorder.sent.count == 1, "a download in progress needs no second look")
        store.apply(update(2, .signedOut))
        store.refresh(force: true)
        await store.settleForTesting()
        #expect(recorder.sent.count == 2)
    }

    @Test func copyAndOpenCopiesTheCodeAndOpensGithubsPage() {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let expires = recorder.now.addingTimeInterval(300)
        store.apply(update(1, .signingIn, session: .init(purpose: .login, code: "ABCD-1234", url: URL(string: "https://github.com/login/device"), expiresAt: expires)))
        store.copyCodeAndOpen()
        #expect(recorder.copied == ["ABCD-1234"])
        #expect(recorder.opened == [URL(string: "https://github.com/login/device")!])
    }

    @Test func copyAndOpenDoesNothingBeforeTheCodeArrivesOrForAForeignPage() {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let expires = recorder.now.addingTimeInterval(300)
        store.apply(update(1, .signingIn, session: .init(purpose: .login, expiresAt: expires)))
        store.copyCodeAndOpen()
        store.apply(update(2, .signingIn, session: .init(purpose: .login, code: "ABCD-1234", url: URL(string: "https://example.com/login"), expiresAt: expires)))
        store.copyCodeAndOpen()
        #expect(recorder.copied.isEmpty)
        #expect(recorder.opened.isEmpty)
    }
}
