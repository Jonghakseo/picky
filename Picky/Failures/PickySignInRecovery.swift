//
//  PickySignInRecovery.swift
//  Picky
//
//  Renews an expired sign-in from the failure itself. One object for the whole
//  app: several conversations can fail on the same account at once, and they
//  then share one browser sign-in and learn of its result together.
//

import Combine
import Foundation

@MainActor
final class PickySignInRecovery: ObservableObject {
    enum Phase: Equatable {
        case idle
        /// The provider's page is open in the browser.
        case waiting
        /// The account is signed in again. Nothing was sent: the user continues each conversation.
        case signedIn
        case failed
        /// The browser signed in to another account, which was stored beside the expired one and not put in use.
        case otherAccount(String)
    }

    static let shared = PickySignInRecovery()

    @Published private var attempts: [PickySignInTarget: Phase] = [:]
    private var settledAt: [PickySignInTarget: Date] = [:]
    /// Ends the sign-in a settings screen runs for a provider.
    private var endSettingsSignIn: [PickyPiOAuthLoginProvider: () -> Void] = [:]
    private var tasks: [PickyPiOAuthLoginProvider: (target: PickySignInTarget, id: UUID, task: Task<Void, Never>)] = [:]
    private var runner: PickyPiOAuthLoginRunning?
    private var onAccountsChanged: () -> Void = {}
    private let now: () -> Date
    /// A browser tab can be closed without a word, and the daemon holds the provider until the attempt ends.
    private let timeout: Duration

    init(now: @escaping () -> Date = Date.init, timeout: Duration = .seconds(600)) {
        self.now = now
        self.timeout = timeout
    }

    func start(companion: CompanionManager, usageLimits: PickyUsageLimitsStore) {
        configure(runner: companion.makePiOAuthLoginRunner()) { [weak companion, weak usageLimits] in
            companion?.refreshMainAgentModelOptions()
            usageLimits?.refresh()
        }
    }

    func configure(runner: PickyPiOAuthLoginRunning, onAccountsChanged: @escaping () -> Void) {
        self.runner = runner
        self.onAccountsChanged = onAccountsChanged
    }

    /// The state for a failure from `failedAt`. A result from before it says nothing about this one: the account expired again.
    func phase(for target: PickySignInTarget, failedAt: Date) -> Phase {
        let phase = attempts[target] ?? .idle
        if phase != .waiting, let settledAt = settledAt[target], settledAt < failedAt { return .idle }
        return phase
    }

    /// Opens the provider's sign-in page for exactly this account. A second request for the same account joins the one that
    /// runs; one for another account replaces it, since a provider takes one sign-in at a time.
    func signIn(_ target: PickySignInTarget) {
        guard let runner, tasks[target.provider]?.target != target else { return }
        yield(target.provider)
        endSettingsSignIn.removeValue(forKey: target.provider)?()
        let id = UUID()
        attempts[target] = .waiting
        let task = Task { [weak self] in
            let result: Phase
            do {
                let status = try await runner.signIn(provider: target.provider, method: .browser, accountID: target.accountID, onDeviceCode: { _ in })
                result = Self.outcome(of: status, for: target)
            } catch let error as PickyPiOAuthReloadError {
                // The sign-in is stored and the next request reads it; only the model lists could not be refreshed.
                result = Self.outcome(of: error.status, for: target)
            } catch {
                result = .failed
            }
            self?.finish(target, id: id, with: result)
        }
        tasks[target.provider] = (target, id, task)
        Task { [weak self, timeout] in
            try? await Task.sleep(for: timeout)
            guard let self, tasks[target.provider]?.id == id else { return }
            cancel(target)
            settle(target, as: .failed)
        }
    }

    /// Ends the attempt that holds `provider`, so Settings can sign in or switch accounts. The provider takes one sign-in
    /// at a time and the newest request wins, so a sign-in started from a failure later calls `endingSignIn`.
    func yield(_ provider: PickyPiOAuthLoginProvider, endingSignIn: (() -> Void)? = nil) {
        if let running = tasks[provider] { cancel(running.target) }
        if let endingSignIn { endSettingsSignIn[provider] = endingSignIn }
    }

    func cancel(_ target: PickySignInTarget) {
        guard let running = tasks[target.provider], running.target == target else { return }
        tasks[target.provider] = nil
        attempts[target] = .idle
        runner?.cancel(provider: target.provider)
        running.task.cancel()
    }

    private func finish(_ target: PickySignInTarget, id: UUID, with result: Phase) {
        // A cancelled attempt reports late; the next one owns the state by then.
        guard tasks[target.provider]?.id == id else { return }
        tasks[target.provider] = nil
        settle(target, as: result)
        if result != .failed { onAccountsChanged() }
    }

    private func settle(_ target: PickySignInTarget, as result: Phase) {
        settledAt[target] = now()
        attempts[target] = result
    }

    private static func outcome(of status: PickyPiOAuthLoginAuthStatus, for target: PickySignInTarget) -> Phase {
        guard let signedIn = status.signIn?.accountId else { return status.configured ? .signedIn : .failed }
        // Without an account id the failure was on whichever account is in use.
        let expected = target.accountID ?? status.accounts.first(where: \.active)?.id
        guard let expected, signedIn != expected else { return .signedIn }
        return .otherAccount(PickyPiOAuthLoginController.displayName(of: signedIn, in: status.accounts))
    }
}

extension PickySignInRecovery.Phase {
    /// Nil while nothing was tried: the failure's own sentence already asks to sign in.
    var statusText: String? {
        switch self {
        case .idle: nil
        case .waiting: L10n.t("hud.error.signIn.waiting")
        case .signedIn: L10n.t("hud.error.signIn.done")
        case .failed: L10n.t("hud.error.signIn.failed")
        case .otherAccount(let name): L10n.t("hud.error.signIn.otherAccount", name)
        }
    }
}
