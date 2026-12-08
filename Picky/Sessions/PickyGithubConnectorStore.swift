//
//  PickyGithubConnectorStore.swift
//  Picky
//
//  The app's side of the GitHub connector (docs/github-connector-plan.md 4). The Host finds or downloads `gh`, reads
//  the login, and runs the device login; this store draws the state it sends (`githubConnectorUpdated`) and sends the
//  user's choices as commands. The app never runs `gh` and never sees a token.
//
//  The state arrives when the app registers its `github` capability, which happens before any Hub page exists, so the
//  app owns one instance (like the inbox) and the Integrations page and later the Pickle chips read it.
//
//  The browser opens only when the user presses the button that says so, and only for GitHub's own page.
//

import AppKit
import Combine
import Foundation

@MainActor
final class PickyGithubConnectorStore: ObservableObject {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    struct Environment {
        /// Sends one command over the connection to the Host.
        var send: (PickyCommandEnvelope) async throws -> Void
        var log: (String) -> Void
        var now: () -> Date = { Date() }
        var openURL: (URL) -> Void = { url in
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
            NSWorkspace.shared.open(url)
        }
        var copyToPasteboard: (String) -> Void = { text in
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
        }
        /// Looking at `gh` again costs the Host a process and a network call, so the card does not ask more often than this.
        var refreshInterval: TimeInterval = 5

        /// Sends nothing: for a Hub that has no connection (unit tests, renders).
        static let inert = Environment(send: { _ in }, log: { _ in })
    }

    /// The Host's last state. Nil before it said anything on this connection.
    @Published private(set) var update: PickyGithubConnectorUpdate?
    /// The switch position the user just chose, until the Host confirms it or refuses.
    @Published private(set) var pendingWatching: Bool?
    /// The last command the Host refused (or that could not be sent). Cleared by the next state or the next command.
    @Published private(set) var commandError: PickyGithubCommandError?

    private let environment: Environment
    private var lastRevision = -1
    private var lastRefresh: Date?
    /// The last command handed to the connection: commands go out one after the other, in the order they were made.
    private var sendTail: Task<Void, Never> = Task { @MainActor in }
    private var observation: Task<Void, Never>?

    init(environment: Environment) {
        self.environment = environment
    }

    /// A store that sends through `client` and follows its events. Subscribe before the connection starts: the Host sends
    /// the first state as soon as the app registers.
    convenience init(client: any PickyAgentClient, log: @escaping (String) -> Void) {
        self.init(environment: .init(send: { [client] in try await client.send($0) }, log: log))
        let events = client.events
        observation = Task { @MainActor [weak self] in
            for await event in events {
                guard let self else { return }
                switch event {
                case .connected, .disconnected: self.connectionChanged()
                case .protocolEvent(let envelope):
                    switch envelope.event {
                    case .githubConnectorUpdated(let update): self.apply(update)
                    case .error(let error): _ = self.handleError(commandID: error.commandId, code: error.code, message: error.message)
                    default: break
                    }
                case .sessionProjectionBootstrapCompletion, .recoverableError: break
                }
            }
        }
    }

    // MARK: - What the card draws

    func presentation(now: Date) -> PickyGithubCardPresentation {
        .make(update: update, commandError: commandError, watchingOverride: pendingWatching, now: now)
    }

    /// The "PR 지켜보기" switch as the user last set it. False before the Host has said anything.
    var isWatching: Bool { pendingWatching ?? update?.watching ?? false }

    /// The account the Host watches with, once `gh` is signed in with enough permission.
    var connectedLogin: String? { update?.state == .connected ? update?.login : nil }

    // MARK: - Host connection and events

    /// Nothing the Host said before the connection changed is still true: a restarted Host counts its revisions from zero.
    func connectionChanged() {
        update = nil
        pendingWatching = nil
        commandError = nil
        lastRevision = -1
        lastRefresh = nil
    }

    func apply(_ update: PickyGithubConnectorUpdate) {
        guard update.revision >= lastRevision else { return }
        lastRevision = update.revision
        self.update = update
        commandError = nil
        // The state carries the switch. An update that still shows the old position (a download's progress, sent before the
        // Host handled the user's choice) must not flip the switch back; a refusal comes as an `error` and clears it.
        if pendingWatching == update.watching { pendingWatching = nil }
    }

    /// An `error` answered one of the GitHub commands. Returns true when it was one of ours, so nothing else reacts to it.
    func handleError(commandID: String?, code: String, message: String) -> Bool {
        guard PickyGithubCommandID.ownsConnector(commandID), let commandID else { return false }
        environment.log("github command refused code=\(code) command=\(commandID)")
        commandError = PickyGithubCommandError(hostCode: code)
        pendingWatching = nil
        return true
    }

    // MARK: - What the user asks for

    /// Looks at `gh` and its login again. Called when the card appears and when the app becomes active; a state that is
    /// already moving (a download, a login) needs no second look. `force` is for a button the user pressed.
    func refresh(force: Bool = false) {
        switch update?.state {
        case .installing?, .signingIn?: return
        default: break
        }
        let now = environment.now()
        if !force, let lastRefresh, now.timeIntervalSince(lastRefresh) < environment.refreshInterval { return }
        lastRefresh = now
        send(.githubStatus(refresh: true), label: "status", reportsFailure: force)
    }

    func install() { send(.githubInstall(), label: "install") }
    func cancelInstall() { send(.githubCancelInstall(), label: "cancel install") }
    func login() { send(.githubLogin(), label: "login") }
    func cancelLogin() { send(.githubCancelLogin(), label: "cancel login") }
    func addScopes() { send(.githubAddScopes(), label: "add scopes") }

    /// The switch moves at once; the Host's next state confirms it, and a refusal puts it back.
    func setWatching(_ enabled: Bool) {
        pendingWatching = enabled
        send(.githubSetWatching(enabled), label: "set watching")
    }

    /// Copies the one-time code and opens GitHub's device page, once `gh` has printed both.
    func copyCodeAndOpen() {
        let session = update?.loginSession
        guard let code = session?.code, let url = PickyGithubCardPresentation.deviceURL(session) else { return }
        environment.copyToPasteboard(code)
        environment.openURL(url)
    }

    // MARK: - Sending

    /// `reportsFailure` is false for a look the user did not ask for: a failed send is logged and the card stays as it was.
    private func send(_ command: PickyCommandEnvelope, label: String, reportsFailure: Bool = true) {
        if reportsFailure { commandError = nil }
        let previous = sendTail
        let work = Task { @MainActor [send = environment.send] in
            await previous.value
            try await send(command)
        }
        sendTail = Task { _ = try? await work.value }
        Task { @MainActor [weak self] in
            do {
                try await work.value
            } catch {
                guard let self else { return }
                self.environment.log("github \(label) not sent: \(error)")
                guard reportsFailure else { return }
                self.commandError = .other
                self.pendingWatching = nil
            }
        }
    }

    /// Waits until every command handed to the connection so far was sent.
    func settleForTesting() async { await sendTail.value }
}
