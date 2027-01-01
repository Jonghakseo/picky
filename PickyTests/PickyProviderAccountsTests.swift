//
//  PickyProviderAccountsTests.swift
//  PickyTests
//
//  Several stored accounts per provider: what the app sends to switch between them, what the
//  Settings list and the Hub limit cards show, and the daemon messages they are built from.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyProviderAccountsTests {
    private static let personal = PickyPiOAuthAccount(id: "acct-a", label: "me@example.com", name: nil, active: true)
    private static let work = PickyPiOAuthAccount(id: "acct-b", label: "work@example.com", name: "Work", active: false)

    // MARK: - Daemon messages

    @Test func decodesAStatusWithStoredAccountsAndTheSignInItAnswers() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "pi-oauth-status-accounts.event.json" })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: url))
        guard case .piOAuthStatus(let event) = envelope.event else {
            Issue.record("Expected piOAuthStatus")
            return
        }
        let status = event.authStatus
        #expect(status.accounts.map(\.id) == ["8c1d02e4a5b6", "3f9a1c0b7d2e", "a71b93c2d004"])
        #expect(status.accounts.map(\.active) == [true, false, false])
        #expect(status.accounts[1].givenName == "Work")
        #expect(status.accounts[2].givenName == nil)
        #expect(status.signIn == PickyPiOAuthSignInResult(accountId: "3f9a1c0b7d2e", outcome: .refreshed))
    }

    @Test func decodesEveryStoredAccountOfTheLimitsSnapshot() throws {
        let url = try #require(try fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "usage-limits-result.event.json" })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: url))
        guard case .usageLimitsResult(let result) = envelope.event, let snapshot = result.snapshot else {
            Issue.record("Expected usageLimitsResult with a snapshot")
            return
        }
        let accounts = snapshot.accounts(of: .anthropic)
        #expect(accounts.map(\.accountId) == ["8c1d02e4a5b6", "3f9a1c0b7d2e"])
        #expect(accounts[0].active && !accounts[0].needsLogin)
        #expect(accounts[1].needsLogin)
        #expect(accounts[1].weekly?.remainingPercent == 59)
        #expect(snapshot.accounts(of: .openaiCodex).isEmpty)
        #expect(snapshot.account("3f9a1c0b7d2e", of: .anthropic)?.name == "Work")
    }

    // MARK: - Commands

    @Test func switchingNamesTheAccountAndDoesNotReloadTheDaemons() async throws {
        let client = FakePickyAgentClient()
        client.beforeSend = { command in
            guard command.type == .switchPiOAuthAccount, let provider = command.providerId else { return }
            var switched = [Self.personal, Self.work]
            switched[0].active = false
            switched[1].active = true
            client.emit(.protocolEvent(Self.envelope(.piOAuthStatus(PickyPiOAuthStatusEvent(
                requestId: command.id, providerId: provider, configured: true, source: "stored", label: nil, accounts: switched
            )))))
        }
        let runner = PickyPiOAuthLoginAgentRunner(client: client)

        let status = try await runner.switchAccount(provider: .anthropic, accountID: "acct-b")

        #expect(status.accounts.first { $0.active }?.id == "acct-b")
        #expect(client.sentCommands.map(\.type) == [.switchPiOAuthAccount])
        #expect(client.sentCommands.first?.accountId == "acct-b")
        #expect(client.sentCommands.first?.providerId == .anthropic)
    }

    @Test func removingOneAccountAndRenamingOneNameThatAccount() async throws {
        let client = FakePickyAgentClient()
        client.beforeSend = { command in
            switch command.type {
            case .signOutPiOAuth, .renamePiOAuthAccount:
                client.emit(.protocolEvent(Self.envelope(.piOAuthStatus(PickyPiOAuthStatusEvent(
                    requestId: command.id, providerId: .anthropic, configured: true, source: "stored", label: nil, accounts: [Self.personal]
                )))))
            case .reloadPiAuthentication:
                client.emit(.protocolEvent(Self.envelope(.piAuthenticationReloaded(PickyPiAuthenticationReloadedEvent(requestId: command.id, reloadedHandleCount: 1)))))
            default:
                break
            }
        }
        let runner = PickyPiOAuthLoginAgentRunner(client: client, reloadTimeoutNanoseconds: 100_000_000)

        _ = try await runner.signOut(provider: .anthropic, accountID: "acct-b")
        _ = try await runner.renameAccount(provider: .anthropic, accountID: "acct-a", name: "Personal")

        #expect(client.sentCommands.map(\.type) == [.signOutPiOAuth, .reloadPiAuthentication, .renamePiOAuthAccount])
        #expect(client.sentCommands[0].accountId == "acct-b")
        #expect(client.sentCommands[2].accountId == "acct-a")
        #expect(client.sentCommands[2].name == "Personal")
    }

    // MARK: - Controller

    @Test func switchingMovesTheAccountInUseSaysSoAndAsksForFreshLimits() async {
        let runner = AccountsRunner(accounts: [Self.personal, Self.work])
        var changes = 0
        let controller = PickyPiOAuthLoginController(runner: runner, onAccountsChanged: { changes += 1 })
        controller.refresh(provider: .anthropic)
        await waitUntil { controller.accounts(for: .anthropic).count == 2 }

        controller.switchAccount(provider: .anthropic, accountID: "acct-b")
        await waitUntil { controller.notices[.anthropic] != nil }

        #expect(controller.accounts(for: .anthropic).first { $0.active }?.id == "acct-b")
        #expect(controller.notices[.anthropic] == .switched("Work"))
        #expect(controller.status(for: .anthropic) == .configured(source: nil))
        #expect(controller.switchingAccountIDs[.anthropic] == nil)
        #expect(changes == 1)
        #expect(runner.switches == ["acct-b"])
    }

    @Test func choosingTheAccountAlreadyInUseOrAnUnknownOneSendsNothing() async {
        let runner = AccountsRunner(accounts: [Self.personal, Self.work])
        let controller = PickyPiOAuthLoginController(runner: runner)
        controller.refresh(provider: .anthropic)
        await waitUntil { controller.accounts(for: .anthropic).count == 2 }

        controller.switchAccount(provider: .anthropic, accountID: "acct-a")
        controller.switchAccount(provider: .anthropic, accountID: "missing")
        await Task.yield()

        #expect(runner.switches.isEmpty)
        #expect(controller.notices[.anthropic] == nil)
    }

    @Test func aFailedSwitchKeepsTheAccountsOnScreenAndSaysWhy() async {
        let runner = AccountsRunner(accounts: [Self.personal, Self.work])
        runner.switchError = PickyPiOAuthLoginError.daemon("Unknown anthropic account: acct-b")
        let controller = PickyPiOAuthLoginController(runner: runner)
        controller.refresh(provider: .anthropic)
        await waitUntil { controller.accounts(for: .anthropic).count == 2 }

        controller.switchAccount(provider: .anthropic, accountID: "acct-b")
        await waitUntil { controller.notices[.anthropic] != nil }

        #expect(controller.notices[.anthropic] == .failed("Unknown anthropic account: acct-b"))
        #expect(controller.accounts(for: .anthropic).first { $0.active }?.id == "acct-a")
        #expect(controller.status(for: .anthropic) == .configured(source: nil))
    }

    @Test func addingAnAccountThatIsAlreadyListedSaysSoInsteadOfListingItTwice() async {
        let runner = AccountsRunner(accounts: [Self.personal, Self.work])
        runner.signInResult = PickyPiOAuthSignInResult(accountId: "acct-b", outcome: .refreshed)
        let controller = PickyPiOAuthLoginController(runner: runner)
        controller.refresh(provider: .anthropic)
        await waitUntil { controller.accounts(for: .anthropic).count == 2 }

        controller.signIn(provider: .anthropic)
        await waitUntil { controller.notices[.anthropic] != nil }

        #expect(controller.notices[.anthropic] == .alreadyConnected("Work"))
        #expect(controller.accounts(for: .anthropic).count == 2)

        // Signing one account in again on purpose is the expected result, not news.
        controller.signIn(provider: .anthropic, accountID: "acct-b")
        await waitUntil { runner.signIns.count == 2 }
        await waitUntil { controller.status(for: .anthropic) == .configured(source: nil) }
        #expect(controller.notices[.anthropic] == nil)
        #expect(runner.signIns == [nil, "acct-b"])
    }

    @Test func disconnectingOneAccountAsksAboutThatAccountAndRemovesOnlyIt() async {
        let runner = AccountsRunner(accounts: [Self.personal, Self.work])
        let controller = PickyPiOAuthLoginController(runner: runner)
        controller.refresh(provider: .anthropic)
        await waitUntil { controller.accounts(for: .anthropic).count == 2 }

        controller.requestSignOut(provider: .anthropic, accountID: "acct-b")
        #expect(controller.pendingSignOut == PickyPiOAuthSignOutTarget(provider: .anthropic, accountID: "acct-b"))
        controller.confirmSignOut(provider: .anthropic)
        await waitUntil { controller.accounts(for: .anthropic).count == 1 }

        #expect(runner.signOuts == ["acct-b"])
        #expect(controller.accounts(for: .anthropic).map(\.id) == ["acct-a"])
        #expect(controller.status(for: .anthropic) == .configured(source: nil))
    }

    // MARK: - What the rows and cards show

    @Test func anAccountWithoutANameIsCalledByItsPlaceInTheList() {
        let accounts = [Self.personal, Self.work, PickyPiOAuthAccount(id: "acct-c", label: nil, name: nil, active: false)]
        let names = LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            accounts.map { PickyPiOAuthLoginController.displayName(of: $0.id, in: accounts) }
        }
        #expect(names == ["me@example.com", "Work", "Account 3"])
    }

    @Test func aSingleAccountHasNothingToChooseAndAnExpiredOneCannotBeChosen() {
        let alone = PickyOAuthAccountRowPresentation(account: Self.personal, limits: nil, accountCount: 1, isSwitching: false, isBusy: false)
        #expect(!alone.showsChoice && !alone.showsInUse && !alone.canSwitch)

        let inUse = PickyOAuthAccountRowPresentation(account: Self.personal, limits: nil, accountCount: 2, isSwitching: false, isBusy: false)
        #expect(inUse.showsChoice && inUse.showsInUse && !inUse.canSwitch)

        let waiting = PickyOAuthAccountRowPresentation(account: Self.work, limits: Self.limits("acct-b", session: 100), accountCount: 2, isSwitching: false, isBusy: false)
        #expect(waiting.canSwitch && !waiting.needsLogin)

        let expired = PickyOAuthAccountRowPresentation(account: Self.work, limits: Self.limits("acct-b", session: nil, needsLogin: true), accountCount: 2, isSwitching: false, isBusy: false)
        #expect(expired.needsLogin && !expired.canSwitch)

        let duringSwitch = PickyOAuthAccountRowPresentation(account: Self.work, limits: nil, accountCount: 2, isSwitching: true, isBusy: false)
        #expect(!duringSwitch.canSwitch)
        #expect(expired.showsSignInAgain && !waiting.showsSignInAgain)
    }

    // Google reports no limits for the AI Ultra plan, so Picky cannot tell that its 7-day sign-in ended. Each row keeps
    // its own sign-in-again button, and the account can still be chosen.
    @Test func anAccountWhoseLimitsPickyCannotReadAlwaysOffersSignInAgain() {
        let ultra = PickyOAuthAccountRowPresentation(account: Self.work, limits: nil, readsLimits: false, accountCount: 2, isSwitching: false, isBusy: false)
        #expect(ultra.showsSignInAgain && !ultra.needsLogin && ultra.canSwitch)
        #expect(PickyPiOAuthLoginProvider.googleAIUltra.usageProvider == nil)
    }

    @Test func connectedAccountsFixAnAccountWithoutThePlanAndAnEndedSignInIsRenewedInPlace() {
        #expect(PickyMessagePresentationCode.providerAuthRequired.isFixedByConnectingAnAccount)
        let ended = PickyMessagePresentation(code: .googleAiUltraSignInRequired, params: .init(detail: "ended", accountId: "acct-a"))
        #expect(ended.signInTarget == PickySignInTarget(provider: .googleAIUltra, accountID: "acct-a"))
        #expect(!PickyMessagePresentationCode.googleAiUltraSignInRequired.isFixedByConnectingAnAccount)
        #expect(PickyMessagePresentationCode.googleAiUltraNotEligible.isFixedByConnectingAnAccount)
        #expect(!PickyMessagePresentationCode.googleAiUltraAllowanceReached.isFixedByConnectingAnAccount)
        #expect(!PickyMessagePresentationCode.googleAiUltraUnavailable.isFixedByConnectingAnAccount)
    }

    @Test func disconnectingTheAccountInUseWarnsThatTheNextOneTakesOver() {
        let accounts = [Self.personal, Self.work]
        LocaleManager.shared.withTemporaryChoiceForTesting(.english) {
            let inUse = PickyOAuthSignOutConfirmation(target: .init(provider: .anthropic, accountID: "acct-a"), accounts: accounts)
            #expect(inUse.title == "Disconnect me@example.com?")
            #expect(inUse.message == L10n.t("settings.oauth.disconnect.confirmation.nextAccount"))

            let waiting = PickyOAuthSignOutConfirmation(target: .init(provider: .anthropic, accountID: "acct-b"), accounts: accounts)
            #expect(waiting.title == "Disconnect Work?")
            #expect(waiting.message == L10n.t("settings.oauth.disconnect.confirmation.message"))

            let last = PickyOAuthSignOutConfirmation(target: .init(provider: .anthropic, accountID: "acct-a"), accounts: [Self.personal])
            #expect(last.message == L10n.t("settings.oauth.disconnect.confirmation.message"))

            let single = PickyOAuthSignOutConfirmation(target: .init(provider: .anthropic, accountID: nil), accounts: [])
            #expect(single.title == L10n.t("settings.oauth.disconnect.confirmation.title"))
        }
    }

    @Test func theLimitCardOffersTheAccountWithTheMostSessionLeftOnlyWhenTheOneInUseIsNearlyOut() {
        let healthy = PickyUsageAccountsPresentation(accounts: [
            Self.limits("acct-a", session: 62, active: true),
            Self.limits("acct-b", session: 100),
        ])
        #expect(healthy.activeName == "acct-a@example.com")
        #expect(healthy.others.map(\.isSuggested) == [false])
        #expect(healthy.noticeLine == nil)

        let exhausted = PickyUsageAccountsPresentation(accounts: [
            Self.limits("acct-a", session: 0, active: true),
            Self.limits("acct-b", session: 80),
            Self.limits("acct-c", session: 100, needsLogin: true),
            Self.limits("acct-d", session: 95),
            Self.limits("acct-e", session: 20),
        ])
        #expect(exhausted.others.filter(\.isSuggested).map(\.account.accountId) == ["acct-d"])
        #expect(exhausted.noticeLine?.tone == .warning)

        // Nobody has enough left to be worth a switch: no button stands out.
        let allLow = PickyUsageAccountsPresentation(accounts: [
            Self.limits("acct-a", session: 5, active: true),
            Self.limits("acct-b", session: 30),
        ])
        #expect(allLow.others.map(\.isSuggested) == [false])
        #expect(allLow.noticeLine == nil)
    }

    @Test func theLimitCardConfirmsASwitchOnlyOnceItShowsTheNewAccount() {
        let accounts = [Self.limits("acct-a", session: 0, active: true), Self.limits("acct-b", session: 100)]

        let reading = PickyUsageAccountsPresentation(accounts: accounts, notice: .switched("acct-b"), isRefreshing: true)
        #expect(reading.noticeLine == nil)
        #expect(reading.isSwitching)

        let shown = PickyUsageAccountsPresentation(accounts: accounts, notice: .switched("acct-b"), isRefreshing: false)
        #expect(shown.noticeLine?.tone == .success)
        #expect(!shown.isSwitching)

        let failed = PickyUsageAccountsPresentation(accounts: accounts, notice: .failed("No such account"))
        #expect(failed.noticeLine == .init(tone: .error, message: "No such account"))

        #expect(PickyUsageAccountsPresentation().activeName == nil)
    }

    // MARK: - Fixtures

    private static func limits(_ id: String, session: Double?, active: Bool = false, needsLogin: Bool = false) -> PickyUsageLimitsAccount {
        PickyUsageLimitsAccount(
            provider: .anthropic, accountId: id, label: "\(id)@example.com", name: nil, active: active, plan: "Max 5x",
            checkedAt: nil, errorMessage: nil, needsLogin: needsLogin,
            session: session.map { PickyUsageLimitWindow(usedPercent: 100 - $0, resetsAt: nil) },
            weekly: nil
        )
    }

    private static func envelope(_ event: PickyEvent) -> PickyEventEnvelope {
        PickyEventEnvelope(
            id: "event-\(UUID().uuidString)",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: Date(timeIntervalSince1970: 1_800_000_000),
            event: event
        )
    }
}

/// A daemon with stored accounts, reduced to what the controller needs from it.
@MainActor
private final class AccountsRunner: PickyPiOAuthLoginRunning {
    private var accounts: [PickyPiOAuthAccount]
    var switchError: Error?
    var signInResult: PickyPiOAuthSignInResult?
    private(set) var switches: [String] = []
    private(set) var signIns: [String?] = []
    private(set) var signOuts: [String?] = []

    init(accounts: [PickyPiOAuthAccount]) {
        self.accounts = accounts
    }

    private var status: PickyPiOAuthLoginAuthStatus {
        .init(configured: accounts.contains { $0.active }, source: "stored", accounts: accounts)
    }

    func authStatus(for provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus { status }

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
        signIns.append(accountID)
        var result = status
        result.signIn = signInResult
        return result
    }

    func signOut(provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus {
        try await signOut(provider: provider, accountID: nil)
    }

    func signOut(provider: PickyPiOAuthLoginProvider, accountID: String?) async throws -> PickyPiOAuthLoginAuthStatus {
        signOuts.append(accountID)
        accounts.removeAll { $0.id == accountID }
        return status
    }

    func switchAccount(provider: PickyPiOAuthLoginProvider, accountID: String) async throws -> PickyPiOAuthLoginAuthStatus {
        if let switchError { throw switchError }
        switches.append(accountID)
        accounts = accounts.map { account in
            var next = account
            next.active = account.id == accountID
            return next
        }
        return status
    }

    func cancel(provider: PickyPiOAuthLoginProvider) {}
}

@MainActor
private func waitUntil(_ predicate: @escaping @MainActor () -> Bool) async {
    for _ in 0..<400 {
        if predicate() { return }
        await Task.yield()
    }
}
