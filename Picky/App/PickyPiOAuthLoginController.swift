//
//  PickyPiOAuthLoginController.swift
//  Picky
//
//  Provider-specific Pi OAuth login launched from Settings without opening a terminal.
//

import AppKit
import Combine
import Foundation

struct PickyPiOAuthLoginAuthStatus: Codable, Equatable {
    var configured: Bool
    var source: String?
    var label: String?
    /// The provider's stored sign-ins. Empty for a daemon that keeps a single one.
    var accounts: [PickyPiOAuthAccount] = []
    /// Only after a sign-in: the account it landed on.
    var signIn: PickyPiOAuthSignInResult?
}

/// One line under a provider about what the last action did. Cleared by the next action.
enum PickyPiOAuthNotice: Equatable {
    /// The account now in use, by display name.
    case switched(String)
    /// A sign-in landed on an account that was already stored.
    case alreadyConnected(String)
    case failed(String)
}

struct PickyPiOAuthSignOutTarget: Equatable {
    let provider: PickyPiOAuthLoginProvider
    /// Nil: the provider's single sign-in (a daemon without stored accounts, or an API key fallback).
    let accountID: String?
}

enum PickyPiOAuthLoginStatus: Equatable {
    case unknown
    case checking
    case notConfigured
    case configured(source: String?)
    case signingIn
    case signingOut
    case failed(String)
}

enum PickyPiOAuthLoginProvider: String, CaseIterable, Identifiable, Codable, Sendable {
    case openAICodex = "openai-codex"
    case anthropic = "anthropic"
    /// Pi 1.9.0's Google AI Ultra plan sign-in. The Pro plan is not included.
    case googleAIUltra = "google-ai-ultra"

    var id: String { rawValue }

    /// The providers setup offers. Google AI Ultra is connected from Settings, where its terms and limits are shown.
    static let onboardingCases: [PickyPiOAuthLoginProvider] = [.openAICodex, .anthropic]

    var titleKey: String {
        switch self {
        case .openAICodex: "settings.oauth.provider.openai.title"
        case .anthropic: "settings.oauth.provider.anthropic.title"
        case .googleAIUltra: "settings.oauth.provider.googleAiUltra.title"
        }
    }

    var subtitleKey: String {
        switch self {
        case .openAICodex: "settings.oauth.provider.openai.subtitle"
        case .anthropic: "settings.oauth.provider.anthropic.subtitle"
        case .googleAIUltra: "settings.oauth.provider.googleAiUltra.subtitle"
        }
    }

    /// Login methods the Pi SDK offers for this provider. Only OpenAI Codex
    /// asks Picky to choose between browser callback and device code login.
    var supportedLoginMethods: [PickyPiOAuthLoginMethod] {
        switch self {
        case .openAICodex: [.browser, .deviceCode]
        case .anthropic, .googleAIUltra: [.browser]
        }
    }
}

/// The user's chosen sign-in method. The raw value is the option id the Pi SDK
/// uses in its login method `select` prompt.
enum PickyPiOAuthLoginMethod: String, Equatable, Sendable {
    case browser = "browser"
    case deviceCode = "device_code"
}

/// A device code the user must enter on the provider's verification page.
struct PickyPiOAuthDeviceCode: Equatable, Sendable {
    let verificationURL: URL
    let userCode: String
}

@MainActor
protocol PickyPiOAuthLoginRunning: AnyObject {
    func authStatus(for provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus
    func signIn(
        provider: PickyPiOAuthLoginProvider,
        method: PickyPiOAuthLoginMethod,
        onDeviceCode: @escaping @MainActor (PickyPiOAuthDeviceCode) -> Void
    ) async throws -> PickyPiOAuthLoginAuthStatus
    func signOut(provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus
    func cancel(provider: PickyPiOAuthLoginProvider)
    /// Signs in and, with `accountID`, signs that stored account in again when the provider cannot say who signed in.
    func signIn(
        provider: PickyPiOAuthLoginProvider,
        method: PickyPiOAuthLoginMethod,
        accountID: String?,
        onDeviceCode: @escaping @MainActor (PickyPiOAuthDeviceCode) -> Void
    ) async throws -> PickyPiOAuthLoginAuthStatus
    func signOut(provider: PickyPiOAuthLoginProvider, accountID: String?) async throws -> PickyPiOAuthLoginAuthStatus
    func switchAccount(provider: PickyPiOAuthLoginProvider, accountID: String) async throws -> PickyPiOAuthLoginAuthStatus
    func renameAccount(provider: PickyPiOAuthLoginProvider, accountID: String, name: String) async throws -> PickyPiOAuthLoginAuthStatus
}

/// A runner that keeps one sign-in per provider needs none of the account operations.
extension PickyPiOAuthLoginRunning {
    func signIn(
        provider: PickyPiOAuthLoginProvider,
        method: PickyPiOAuthLoginMethod,
        accountID: String?,
        onDeviceCode: @escaping @MainActor (PickyPiOAuthDeviceCode) -> Void
    ) async throws -> PickyPiOAuthLoginAuthStatus {
        try await signIn(provider: provider, method: method, onDeviceCode: onDeviceCode)
    }

    func signOut(provider: PickyPiOAuthLoginProvider, accountID: String?) async throws -> PickyPiOAuthLoginAuthStatus {
        try await signOut(provider: provider)
    }

    func switchAccount(provider: PickyPiOAuthLoginProvider, accountID: String) async throws -> PickyPiOAuthLoginAuthStatus {
        throw PickyPiOAuthLoginError.daemon("Account switching is unavailable")
    }

    func renameAccount(provider: PickyPiOAuthLoginProvider, accountID: String, name: String) async throws -> PickyPiOAuthLoginAuthStatus {
        throw PickyPiOAuthLoginError.daemon("Account renaming is unavailable")
    }
}

@MainActor
final class PickyPiOAuthLoginController: ObservableObject {
    @Published private var statuses: [PickyPiOAuthLoginProvider: PickyPiOAuthLoginStatus]
    /// The sign-out waiting for the user's confirmation.
    @Published private(set) var pendingSignOut: PickyPiOAuthSignOutTarget?
    /// Each provider's stored sign-ins, as of its last status.
    @Published private var storedAccounts: [PickyPiOAuthLoginProvider: [PickyPiOAuthAccount]] = [:]
    @Published private(set) var notices: [PickyPiOAuthLoginProvider: PickyPiOAuthNotice] = [:]
    /// The account a switch that has not answered yet is moving to.
    @Published private(set) var switchingAccountIDs: [PickyPiOAuthLoginProvider: String] = [:]
    /// Device codes waiting for the user to enter them. Present only while the
    /// matching device code sign-in is in flight.
    @Published private(set) var deviceCodes: [PickyPiOAuthLoginProvider: PickyPiOAuthDeviceCode] = [:]
    /// The method of the sign-in currently in flight, so the UI can describe
    /// what it is waiting for before the device code arrives.
    @Published private(set) var inFlightMethods: [PickyPiOAuthLoginProvider: PickyPiOAuthLoginMethod] = [:]

    private let runner: PickyPiOAuthLoginRunning
    private let recovery: PickySignInRecovery
    /// Runs after a sign-in or sign-out finished and every daemon reloaded its
    /// credentials, so the model list can be read again. Without it a screen
    /// keeps the list from before the change: setup would report "no usable
    /// model" for an account it just connected.
    private let onAccountsChanged: @MainActor () -> Void
    private var tasks: [PickyPiOAuthLoginProvider: Task<Void, Never>] = [:]
    private var signInAttemptIDs: [PickyPiOAuthLoginProvider: UUID] = [:]

    init(runner: PickyPiOAuthLoginRunning, recovery: PickySignInRecovery = .shared, onAccountsChanged: @escaping @MainActor () -> Void = {}) {
        self.runner = runner
        self.recovery = recovery
        self.onAccountsChanged = onAccountsChanged
        self.statuses = Dictionary(uniqueKeysWithValues: PickyPiOAuthLoginProvider.allCases.map { ($0, .unknown) })
    }

    func status(for provider: PickyPiOAuthLoginProvider) -> PickyPiOAuthLoginStatus {
        statuses[provider] ?? .unknown
    }

    var pendingSignOutProvider: PickyPiOAuthLoginProvider? { pendingSignOut?.provider }

    func accounts(for provider: PickyPiOAuthLoginProvider) -> [PickyPiOAuthAccount] {
        storedAccounts[provider] ?? []
    }

    /// What to call an account: its name, or its place in the list when it has none.
    func displayName(of accountID: String, provider: PickyPiOAuthLoginProvider) -> String {
        Self.displayName(of: accountID, in: accounts(for: provider))
    }

    static func displayName(of accountID: String, in accounts: [PickyPiOAuthAccount]) -> String {
        guard let index = accounts.firstIndex(where: { $0.id == accountID }) else { return "" }
        return accounts[index].givenName ?? L10n.t("settings.oauth.account.numbered", index + 1)
    }

    func refreshAll() {
        for provider in PickyPiOAuthLoginProvider.allCases {
            refresh(provider: provider)
        }
    }

    func refresh(provider: PickyPiOAuthLoginProvider) {
        guard !isBusy(provider) else { return }
        statuses[provider] = .checking
        tasks[provider]?.cancel()
        tasks[provider] = Task { [weak self] in
            guard let self else { return }
            do {
                let authStatus = try await runner.authStatus(for: provider)
                guard !Task.isCancelled else { return }
                apply(authStatus, to: provider)
            } catch {
                guard !Task.isCancelled else { return }
                statuses[provider] = .failed(Self.presentableError(error))
            }
            tasks[provider] = nil
        }
    }

    /// Adds an account, or with `accountID` signs that stored account in again.
    func signIn(provider: PickyPiOAuthLoginProvider, method: PickyPiOAuthLoginMethod = .browser, accountID: String? = nil) {
        guard !isBusy(provider), provider.supportedLoginMethods.contains(method) else { return }
        recovery.yield(provider) { [weak self] in
            if self?.status(for: provider) == .signingIn { self?.cancel(provider: provider) }
        }
        let hadAccounts = !accounts(for: provider).isEmpty
        notices[provider] = nil
        statuses[provider] = .signingIn
        deviceCodes[provider] = nil
        inFlightMethods[provider] = method
        let attemptID = UUID()
        signInAttemptIDs[provider] = attemptID
        tasks[provider]?.cancel()
        tasks[provider] = Task { [weak self] in
            guard let self else { return }
            do {
                let authStatus = try await runner.signIn(provider: provider, method: method, accountID: accountID) { [weak self] deviceCode in
                    // Ignore codes from a cancelled or superseded attempt.
                    guard let self, self.signInAttemptIDs[provider] == attemptID,
                          self.status(for: provider) == .signingIn else { return }
                    self.deviceCodes[provider] = deviceCode
                }
                guard !Task.isCancelled else { return }
                clearSignInProgress(provider)
                apply(authStatus, to: provider)
                // Adding an account that turned out to be one already listed is worth a line; signing one in again is not.
                if hadAccounts, accountID == nil, let signIn = authStatus.signIn, signIn.outcome == .refreshed {
                    notices[provider] = .alreadyConnected(displayName(of: signIn.accountId, provider: provider))
                }
                onAccountsChanged()
            } catch is CancellationError {
                guard !Task.isCancelled else { return }
                clearSignInProgress(provider)
                statuses[provider] = hadAccounts ? .configured(source: nil) : .notConfigured
            } catch {
                guard !Task.isCancelled else { return }
                clearSignInProgress(provider)
                settle(provider, failure: error, keepsAccounts: hadAccounts)
            }
            tasks[provider] = nil
        }
    }

    /// Puts a stored account in use everywhere. There is nothing to confirm: switching back is one more click.
    func switchAccount(provider: PickyPiOAuthLoginProvider, accountID: String) {
        guard !isBusy(provider), switchingAccountIDs[provider] == nil,
              let account = accounts(for: provider).first(where: { $0.id == accountID }), !account.active else { return }
        recovery.yield(provider)
        notices[provider] = nil
        switchingAccountIDs[provider] = accountID
        Task { [weak self] in
            guard let self else { return }
            defer { switchingAccountIDs[provider] = nil }
            do {
                let authStatus = try await runner.switchAccount(provider: provider, accountID: accountID)
                apply(authStatus, to: provider)
                notices[provider] = .switched(displayName(of: accountID, provider: provider))
                onAccountsChanged()
            } catch {
                notices[provider] = .failed(Self.presentableError(error))
            }
        }
    }

    func renameAccount(provider: PickyPiOAuthLoginProvider, accountID: String, name: String) {
        guard accounts(for: provider).contains(where: { $0.id == accountID }) else { return }
        Task { [weak self] in
            guard let self else { return }
            do {
                apply(try await runner.renameAccount(provider: provider, accountID: accountID, name: name), to: provider)
                onAccountsChanged()
            } catch {
                notices[provider] = .failed(Self.presentableError(error))
            }
        }
    }

    func requestSignOut(provider: PickyPiOAuthLoginProvider, accountID: String? = nil) {
        guard !isBusy(provider) else { return }
        pendingSignOut = PickyPiOAuthSignOutTarget(provider: provider, accountID: accountID)
    }

    func cancelSignOutConfirmation() {
        pendingSignOut = nil
    }

    func confirmSignOut(provider: PickyPiOAuthLoginProvider) {
        guard let target = pendingSignOut, target.provider == provider, !isBusy(provider) else { return }
        pendingSignOut = nil
        recovery.yield(provider)
        let hadOtherAccounts = accounts(for: provider).contains { $0.id != target.accountID }
        notices[provider] = nil
        statuses[provider] = .signingOut
        tasks[provider]?.cancel()
        tasks[provider] = Task { [weak self] in
            guard let self else { return }
            do {
                let authStatus = try await runner.signOut(provider: provider, accountID: target.accountID)
                guard !Task.isCancelled else { return }
                apply(authStatus, to: provider)
                onAccountsChanged()
            } catch is CancellationError {
                guard !Task.isCancelled else { return }
                statuses[provider] = .notConfigured
            } catch {
                guard !Task.isCancelled else { return }
                settle(provider, failure: error, keepsAccounts: hadOtherAccounts || target.accountID != nil)
            }
            tasks[provider] = nil
        }
    }

    func cancel(provider: PickyPiOAuthLoginProvider) {
        runner.cancel(provider: provider)
        tasks[provider]?.cancel()
        tasks[provider] = nil
        signInAttemptIDs[provider] = nil
        clearSignInProgress(provider)
        statuses[provider] = accounts(for: provider).isEmpty ? .notConfigured : .configured(source: nil)
        refresh(provider: provider)
    }

    private func apply(_ authStatus: PickyPiOAuthLoginAuthStatus, to provider: PickyPiOAuthLoginProvider) {
        storedAccounts[provider] = authStatus.accounts
        statuses[provider] = Self.loginStatus(from: authStatus)
    }

    /// A failure that leaves stored accounts behind must not hide them behind the provider-wide failed state.
    private func settle(_ provider: PickyPiOAuthLoginProvider, failure: Error, keepsAccounts: Bool) {
        let message = Self.presentableError(failure)
        if keepsAccounts, !accounts(for: provider).isEmpty {
            statuses[provider] = .configured(source: nil)
            notices[provider] = .failed(message)
        } else {
            statuses[provider] = .failed(message)
        }
    }

    private func clearSignInProgress(_ provider: PickyPiOAuthLoginProvider) {
        deviceCodes[provider] = nil
        inFlightMethods[provider] = nil
    }

    private func isBusy(_ provider: PickyPiOAuthLoginProvider) -> Bool {
        switch status(for: provider) {
        case .signingIn, .signingOut:
            return true
        default:
            return false
        }
    }

    private static func loginStatus(from authStatus: PickyPiOAuthLoginAuthStatus) -> PickyPiOAuthLoginStatus {
        if authStatus.configured {
            // Pi reports saved credentials as the raw enum `stored`; leave it
            // nil so the row shows the localized "saved in Pi" copy instead.
            let source = authStatus.source == "stored" ? nil : authStatus.source
            return .configured(source: authStatus.label ?? source)
        }
        return .notConfigured
    }

    private static func presentableError(_ error: Error) -> String {
        let message = (error as NSError).localizedDescription
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return message.isEmpty ? String(describing: error) : message
    }
}

@MainActor
final class PickyPiOAuthLoginAgentRunner: PickyPiOAuthLoginRunning {
    typealias OpenURL = @MainActor (URL) -> Bool

    private let client: any PickyAgentClient
    private let openURL: OpenURL
    private let statusTimeoutNanoseconds: UInt64
    private let reloadTimeoutNanoseconds: UInt64
    private var loginRequestIDs: [PickyPiOAuthLoginProvider: String] = [:]

    init(
        client: any PickyAgentClient,
        openURL: @escaping OpenURL = { NSWorkspace.shared.open($0) },
        statusTimeoutNanoseconds: UInt64 = 5_000_000_000,
        reloadTimeoutNanoseconds: UInt64 = 10_000_000_000
    ) {
        self.client = client
        self.openURL = openURL
        self.statusTimeoutNanoseconds = statusTimeoutNanoseconds
        self.reloadTimeoutNanoseconds = reloadTimeoutNanoseconds
    }

    func authStatus(for provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus {
        try await requestStatus(provider: provider, commandType: .getPiOAuthStatus, timeoutNanoseconds: statusTimeoutNanoseconds)
    }

    func signIn(
        provider: PickyPiOAuthLoginProvider,
        method: PickyPiOAuthLoginMethod,
        onDeviceCode: @escaping @MainActor (PickyPiOAuthDeviceCode) -> Void
    ) async throws -> PickyPiOAuthLoginAuthStatus {
        try await signIn(provider: provider, method: method, accountID: nil, onDeviceCode: onDeviceCode)
    }

    func signIn(
        provider: PickyPiOAuthLoginProvider,
        method: PickyPiOAuthLoginMethod,
        accountID: String?,
        onDeviceCode: @escaping @MainActor (PickyPiOAuthDeviceCode) -> Void
    ) async throws -> PickyPiOAuthLoginAuthStatus {
        var command = PickyCommandEnvelope(type: .signInPiOAuth, providerId: provider)
        command.accountId = accountID
        loginRequestIDs[provider] = command.id
        defer {
            if loginRequestIDs[provider] == command.id {
                loginRequestIDs[provider] = nil
            }
        }

        let status: PickyPiOAuthLoginAuthStatus
        do {
            status = try await withTaskCancellationHandler(
                operation: {
                    try await awaitStatus(
                        command: command,
                        provider: provider,
                        loginMethod: method,
                        onDeviceCode: onDeviceCode,
                        timeoutNanoseconds: nil
                    )
                },
                onCancel: { [weak self] in
                    Task { @MainActor [weak self] in self?.cancelRequest(provider: provider, requestId: command.id) }
                }
            )
        } catch {
            // The daemon may still be waiting on a callback or prompt when a
            // local browser/event handling failure terminates the response loop.
            cancelRequest(provider: provider, requestId: command.id)
            throw error
        }
        do {
            try await reloadAuthenticationAcrossDaemons()
        } catch {
            throw PickyPiOAuthReloadError(status: status, underlying: error)
        }
        return status
    }

    func signOut(provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus {
        try await signOut(provider: provider, accountID: nil)
    }

    func signOut(provider: PickyPiOAuthLoginProvider, accountID: String?) async throws -> PickyPiOAuthLoginAuthStatus {
        let status = try await requestStatus(
            provider: provider,
            commandType: .signOutPiOAuth,
            accountID: accountID,
            timeoutNanoseconds: statusTimeoutNanoseconds
        )
        try await reloadAuthenticationAcrossDaemons()
        return status
    }

    /// No reload afterwards: every runtime reads the credential file again on its next request, and the
    /// provider stays signed in either way.
    func switchAccount(provider: PickyPiOAuthLoginProvider, accountID: String) async throws -> PickyPiOAuthLoginAuthStatus {
        try await requestStatus(
            provider: provider,
            commandType: .switchPiOAuthAccount,
            accountID: accountID,
            timeoutNanoseconds: statusTimeoutNanoseconds
        )
    }

    func renameAccount(provider: PickyPiOAuthLoginProvider, accountID: String, name: String) async throws -> PickyPiOAuthLoginAuthStatus {
        try await requestStatus(
            provider: provider,
            commandType: .renamePiOAuthAccount,
            accountID: accountID,
            name: name,
            timeoutNanoseconds: statusTimeoutNanoseconds
        )
    }

    func cancel(provider: PickyPiOAuthLoginProvider) {
        guard let requestId = loginRequestIDs[provider] else { return }
        cancelRequest(provider: provider, requestId: requestId)
    }

    private func requestStatus(
        provider: PickyPiOAuthLoginProvider,
        commandType: PickyCommandType,
        accountID: String? = nil,
        name: String? = nil,
        timeoutNanoseconds: UInt64
    ) async throws -> PickyPiOAuthLoginAuthStatus {
        var command = PickyCommandEnvelope(type: commandType, providerId: provider, name: name)
        command.accountId = accountID
        return try await awaitStatus(command: command, provider: provider, timeoutNanoseconds: timeoutNanoseconds)
    }

    private func awaitStatus(
        command: PickyCommandEnvelope,
        provider: PickyPiOAuthLoginProvider,
        loginMethod: PickyPiOAuthLoginMethod = .browser,
        onDeviceCode: @escaping @MainActor (PickyPiOAuthDeviceCode) -> Void = { _ in },
        timeoutNanoseconds: UInt64?
    ) async throws -> PickyPiOAuthLoginAuthStatus {
        let stream = client.events
        let responseTask = Task { @MainActor [client, openURL] in
            for await clientEvent in stream {
                switch clientEvent {
                case .connected, .sessionProjectionBootstrapCompletion:
                    continue
                case .disconnected:
                    throw PickyPiOAuthLoginError.disconnected
                case .recoverableError(let message):
                    throw PickyPiOAuthLoginError.daemon(message)
                case .protocolEvent(let envelope):
                    switch envelope.event {
                    case .piOAuthStatus(let event)
                        where event.requestId == command.id && event.providerId == provider:
                        return event.authStatus
                    case .piOAuthUrlRequested(let event)
                        where event.requestId == command.id && event.providerId == provider:
                        guard let url = URL(string: event.url) else {
                            throw PickyPiOAuthLoginError.invalidURL(event.url)
                        }
                        // Branch on the method the user picked, never on the
                        // payload: a browser login must not be hijacked by a
                        // stray user code, and a code login must not silently
                        // fall back to opening a browser. Status and sign-out
                        // requests never receive this event and keep `.browser`.
                        if loginMethod == .deviceCode {
                            // The user enters the code on the verification page,
                            // possibly in another browser or on another device,
                            // so show it instead of opening the page.
                            guard let userCode = event.userCode, !userCode.isEmpty else {
                                throw PickyPiOAuthLoginError.deviceCodeMissing
                            }
                            onDeviceCode(PickyPiOAuthDeviceCode(verificationURL: url, userCode: userCode))
                            continue
                        }
                        guard openURL(url) else {
                            throw PickyPiOAuthLoginError.browserOpenFailed(event.url)
                        }
                    case .piOAuthPromptRequested(let event)
                        where event.requestId == command.id && event.providerId == provider:
                        switch event.promptType {
                        case .select:
                            guard let option = event.options?.first(where: { $0.id == loginMethod.rawValue }) else {
                                throw PickyPiOAuthLoginError.loginMethodUnavailable(loginMethod)
                            }
                            try await client.send(PickyCommandEnvelope(
                                type: .answerPiOAuthPrompt,
                                requestId: event.requestId,
                                value: .string(option.id),
                                promptId: event.promptId
                            ))
                        case .manualCode:
                            // Browser OAuth races this prompt against the local callback server.
                            // Leave it pending so the callback can win; explicit user cancellation
                            // rejects it through cancelPiOAuth and releases the callback port.
                            continue
                        case .text, .secret:
                            try await client.send(PickyCommandEnvelope(
                                type: .answerPiOAuthPrompt,
                                requestId: event.requestId,
                                promptId: event.promptId,
                                cancelled: true
                            ))
                        }
                    case .error(let error) where error.commandId == command.id:
                        throw PickyPiOAuthLoginError.daemon(error.message)
                    default:
                        continue
                    }
                }
            }
            try Task.checkCancellation()
            throw PickyPiOAuthLoginError.disconnected
        }
        defer { responseTask.cancel() }

        try await client.send(command)
        guard let timeoutNanoseconds else {
            return try await withTaskCancellationHandler(
                operation: { try await responseTask.value },
                onCancel: { responseTask.cancel() }
            )
        }
        return try await withThrowingTaskGroup(of: PickyPiOAuthLoginAuthStatus.self) { group in
            // The waiter is intentionally unstructured so it can subscribe
            // before send(). Cancel it before the task-group scope waits for
            // children, otherwise the timeout child can win while the event
            // stream waiter remains suspended forever.
            defer {
                responseTask.cancel()
                group.cancelAll()
            }
            group.addTask { try await responseTask.value }
            group.addTask {
                try await Task.sleep(nanoseconds: timeoutNanoseconds)
                throw PickyPiOAuthLoginError.timedOut
            }
            return try await group.next()!
        }
    }

    private func reloadAuthenticationAcrossDaemons() async throws {
        let command = PickyCommandEnvelope(type: .reloadPiAuthentication)
        let stream = client.events
        let deliveredCount = try await client.broadcast(command)
        guard deliveredCount > 0 else { throw PickyPiOAuthLoginError.disconnected }

        try await withThrowingTaskGroup(of: Void.self) { group in
            defer { group.cancelAll() }
            group.addTask { @MainActor in
                var receivedCount = 0
                for await clientEvent in stream {
                    switch clientEvent {
                    case .protocolEvent(let envelope):
                        switch envelope.event {
                        case .piAuthenticationReloaded(let event) where event.requestId == command.id:
                            receivedCount += 1
                            if receivedCount >= deliveredCount { return }
                        case .error(let error) where error.commandId == command.id:
                            throw PickyPiOAuthLoginError.daemon(error.message)
                        default:
                            continue
                        }
                    case .disconnected:
                        throw PickyPiOAuthLoginError.disconnected
                    case .recoverableError(let message):
                        throw PickyPiOAuthLoginError.daemon(message)
                    case .connected, .sessionProjectionBootstrapCompletion:
                        continue
                    }
                }
                throw PickyPiOAuthLoginError.disconnected
            }
            group.addTask {
                try await Task.sleep(nanoseconds: self.reloadTimeoutNanoseconds)
                throw PickyPiOAuthLoginError.timedOut
            }
            _ = try await group.next()
        }
    }

    private func cancelRequest(provider: PickyPiOAuthLoginProvider, requestId: String) {
        guard loginRequestIDs[provider] == requestId else { return }
        loginRequestIDs[provider] = nil
        Task { [client] in
            try? await client.send(PickyCommandEnvelope(type: .cancelPiOAuth, requestId: requestId))
        }
    }
}

/// The sign-in succeeded and is stored, but a daemon did not confirm that it read the credentials again.
struct PickyPiOAuthReloadError: LocalizedError {
    let status: PickyPiOAuthLoginAuthStatus
    let underlying: Error
    var errorDescription: String? { underlying.localizedDescription }
}

enum PickyPiOAuthLoginError: LocalizedError, Equatable {
    case daemon(String)
    case disconnected
    case timedOut
    case invalidURL(String)
    case browserOpenFailed(String)
    case loginMethodUnavailable(PickyPiOAuthLoginMethod)
    case deviceCodeMissing

    var errorDescription: String? {
        switch self {
        case .daemon(let message): message
        case .disconnected: L10n.t("settings.oauth.disconnected")
        case .timedOut: L10n.t("settings.oauth.timedOut")
        case .invalidURL(let value): L10n.t("settings.oauth.invalidURL", value)
        case .browserOpenFailed(let value): L10n.t("settings.oauth.browserOpenFailed", value)
        case .loginMethodUnavailable(.browser): L10n.t("settings.oauth.browserUnavailable")
        case .loginMethodUnavailable(.deviceCode): L10n.t("settings.oauth.deviceCodeUnavailable")
        case .deviceCodeMissing: L10n.t("settings.oauth.deviceCodeMissing")
        }
    }
}
