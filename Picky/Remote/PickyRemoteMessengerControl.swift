//
//  PickyRemoteMessengerControl.swift
//  Picky
//
//  `picky telegram-*` as the app runs it (docs/remote-messenger-plan.md,
//  decision 14): the same steps as the Telegram row of Hub > Remote access.
//  Consent stays on the Mac: turning Telegram on, or replacing its bot, needs
//  the user to confirm a dialog in the Hub. The bot token is a secret here as
//  everywhere: it goes to the Keychain and the hub socket, never to a log or
//  an error message. The owner link stays in the app too: the CLI hears only
//  until when it is good, so it never reaches a model.
//

import Foundation

/// What `picky telegram-connect` asks the user to confirm in the Hub: turning Telegram on, replacing its bot with
/// the one of a new token, or both at once (docs/remote-messenger-plan.md, decision 14).
struct PickyTelegramConfirmationRequest: Equatable {
    enum Kind: Equatable {
        /// Off, with no token or the saved one.
        case turnOn
        /// On, with a token other than the saved one.
        case replaceBot
        /// Off, with a token other than the saved one: the replace warning, and confirming also turns it on.
        case replaceBotAndTurnOn

        var turnsOn: Bool { self != .replaceBot }
        var replacesBot: Bool { self != .turnOn }
    }

    let id: UUID
    let kind: Kind
}

/// How the confirmation asked for by `picky telegram-connect` ended.
enum PickyTelegramEnableAnswer: Equatable {
    case confirmed
    case declined
    case timedOut
    /// Confirmed, but the Keychain refused the token; nothing else changed.
    case saveFailed
    /// A newer `picky telegram-connect` took the confirmation over.
    case superseded
}

/// How long each step of a CLI messenger action waits. The daemon gives `messengerConnect`
/// six minutes in all, so the three waits of a connect stay under that.
struct PickyRemoteMessengerControlTimeouts {
    /// The user reading and answering the turn-on confirmation.
    var confirmation: Duration
    /// The gateway reaching the bot after a token or the switch changed.
    var channel: Duration
    /// The gateway answering an owner link request.
    var ownerLink: Duration
    /// A switch written through the Hub's settings reaching this controller.
    var settings: Duration
    var poll: Duration

    static let standard = PickyRemoteMessengerControlTimeouts(
        confirmation: .seconds(300),
        channel: .seconds(30),
        ownerLink: .seconds(5),
        settings: .seconds(5),
        poll: .milliseconds(100)
    )
}

extension PickyRemoteAccessController {
    /// Runs one `picky telegram-*` operation and answers with the channel's snapshot.
    func runMessengerControl(
        _ operation: PickyAppControlMessengerOperation
    ) async -> Result<PickyAppControlMessengerSnapshot, PickyAppControlFailure> {
        switch operation {
        case .status:
            return .success(telegramControlSnapshot())
        case .ownerLink(let openLinkOnMac):
            return .success(await telegramOwnerLinkSnapshot(openLinkOnMac: openLinkOnMac))
        case .off:
            guard let setTelegramEnabled else { return .failure(PickyAppControlFailure.messengerUnavailable) }
            if settings.telegram.enabled {
                setTelegramEnabled(false)
                await waitForMessenger(messengerControlTimeouts.settings) { !$0.settings.telegram.enabled }
            }
            return .success(telegramControlSnapshot())
        case .connect(let token, let fromClipboard, let openLinkOnMac):
            return await connectTelegram(token: token, fromClipboard: fromClipboard, openLinkOnMac: openLinkOnMac)
        }
    }

    private func connectTelegram(
        token given: String?,
        fromClipboard: Bool,
        openLinkOnMac: Bool
    ) async -> Result<PickyAppControlMessengerSnapshot, PickyAppControlFailure> {
        let token: String?
        if let given {
            token = given.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let token, PickyTelegramBotToken.isPlausible(token) else {
                return .failure(PickyAppControlFailure(code: "MESSENGER_TOKEN_INVALID", message: "That is not a Telegram bot token."))
            }
        } else if fromClipboard {
            token = readClipboard()?.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let token, PickyTelegramBotToken.isPlausible(token) else {
                return .failure(PickyAppControlFailure(
                    code: "MESSENGER_TOKEN_INVALID",
                    message: "The clipboard does not hold a Telegram bot token. Copy the token BotFather sent and try again."
                ))
            }
        } else {
            token = nil
            guard hasTelegramToken else {
                return .failure(PickyAppControlFailure(
                    code: "MESSENGER_TOKEN_REQUIRED",
                    message: "No Telegram bot token is saved. Copy the token BotFather sent, then run picky telegram-connect --from-clipboard."
                ))
            }
        }

        // Every change the CLI makes waits for a click on the Mac: turning Telegram on, and a token other than
        // the saved one, whether the channel is on or off. The token reaches the Keychain only once the user confirms.
        let confirmation: PickyTelegramConfirmationRequest.Kind?
        if !settings.telegram.enabled {
            guard setTelegramEnabled != nil else { return .failure(PickyAppControlFailure.messengerUnavailable) }
            let replaces = token.map { hasTelegramToken && !isSavedTelegramToken($0) } ?? false
            confirmation = replaces ? .replaceBotAndTurnOn : .turnOn
        } else if let token, !isSavedTelegramToken(token) {
            confirmation = .replaceBot
        } else {
            confirmation = nil
        }
        if let confirmation {
            showRemoteAccessPage()
            let subject = switch confirmation {
            case .turnOn: "turn Telegram on"
            case .replaceBot: "replace the Telegram bot"
            case .replaceBotAndTurnOn: "replace the Telegram bot and turn Telegram on"
            }
            switch await askToConfirmTelegram(confirmation, token: token, timeout: messengerControlTimeouts.confirmation) {
            case .confirmed:
                break
            case .declined:
                return .failure(PickyAppControlFailure(code: "MESSENGER_NOT_CONFIRMED", message: "The user did not \(subject)."))
            case .timedOut:
                return .failure(PickyAppControlFailure(
                    code: "MESSENGER_CONFIRM_TIMEOUT",
                    message: "Nobody answered the Telegram confirmation in Picky's Hub within 5 minutes, so Picky did not \(subject)."
                ))
            case .saveFailed:
                return .failure(PickyAppControlFailure(
                    code: "MESSENGER_TOKEN_SAVE_FAILED",
                    message: "Picky could not save the token in the Keychain. Try again."
                ))
            case .superseded:
                return .failure(PickyAppControlFailure(
                    code: "MESSENGER_SUPERSEDED",
                    message: "A newer picky telegram-connect took over this confirmation."
                ))
            }
        }

        // Starting the gateway when it is not running is the settings path the switch already took.
        await waitForMessenger(messengerControlTimeouts.channel) {
            [.awaitingOwner, .connected, .failed].contains($0.telegramControlSnapshot().state)
        }
        guard telegramControlSnapshot().state == .awaitingOwner else { return .success(telegramControlSnapshot()) }
        return .success(await telegramOwnerLinkSnapshot(openLinkOnMac: openLinkOnMac))
    }

    /// Asks the gateway for an owner link and shows it where it may be read: the Hub's Telegram row (as a QR
    /// code) and, when asked, the Telegram app on this Mac (never a browser tab). The snapshot says only until when it is good.
    private func telegramOwnerLinkSnapshot(openLinkOnMac: Bool) async -> PickyAppControlMessengerSnapshot {
        guard let link = await fetchTelegramOwnerLink() else { return telegramControlSnapshot() }
        showRemoteAccessPage()
        let openedOnMac = openLinkOnMac && openTelegramOwnerLinkInTelegramApp()
        return telegramControlSnapshot(ownerLink: link, openedOnMac: openedOnMac)
    }

    /// A fresh owner link, or nil when the gateway made none (the snapshot's state says why).
    private func fetchTelegramOwnerLink() async -> PickyRemoteMessengerOwnerLink? {
        guard isHubConnected else { return nil }
        if !isRequestingTelegramOwnerLink { requestTelegramOwnerLink() }
        await waitForMessenger(messengerControlTimeouts.ownerLink) { !$0.isRequestingTelegramOwnerLink }
        return telegramOwnerLink
    }

    private func waitForMessenger(_ timeout: Duration, until condition: (PickyRemoteAccessController) -> Bool) async {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: timeout)
        while !condition(self), clock.now < deadline {
            try? await Task.sleep(for: messengerControlTimeouts.poll)
        }
    }

    /// The channel as the Hub's Telegram row reads it. With no gateway report yet, the state is the
    /// one the settings and the Keychain imply. `ownerLink` is attached only while the bot waits for its owner.
    func telegramControlSnapshot(
        ownerLink: PickyRemoteMessengerOwnerLink? = nil,
        openedOnMac: Bool = false
    ) -> PickyAppControlMessengerSnapshot {
        let enabled = settings.telegram.enabled
        let status = telegramStatus
        var snapshot = PickyAppControlMessengerSnapshot(
            channel: PickyRemoteMessengerChannel.telegram.rawValue,
            enabled: enabled,
            tokenSaved: hasTelegramToken,
            state: .connecting,
            account: status?.account.map { PickyAppControlMessengerSnapshot.Person(name: $0.name, username: $0.username) },
            owner: nil,
            failure: nil,
            ownerLink: nil
        )
        if !enabled {
            snapshot.state = .off
        } else if !hasTelegramToken {
            snapshot.state = .tokenRequired
        } else if case .failed = gatewayState {
            snapshot.state = .failed
            snapshot.failure = PickyAppControlMessengerSnapshot.Failure(code: PickyRemoteMessengerFailureCode.failed.rawValue, retryAt: nil)
        } else if case .running = gatewayState, let status {
            switch status.state {
            // The gateway can lag a just-saved token by a message, as the Hub's row assumes too.
            case .off, .tokenRequired, .connecting:
                snapshot.state = .connecting
            case .awaitingOwner:
                snapshot.state = .awaitingOwner
            case .connected:
                snapshot.state = status.owner == nil ? .connecting : .connected
            case .reconnecting:
                snapshot.state = .reconnecting
            case .failed:
                snapshot.state = .failed
            }
            snapshot.owner = status.owner.map {
                PickyAppControlMessengerSnapshot.Owner(name: $0.name, username: $0.username, approvedAt: $0.approvedAt)
            }
            snapshot.failure = status.failure.map {
                PickyAppControlMessengerSnapshot.Failure(code: $0.code.rawValue, retryAt: $0.retryAt)
            }
        }
        if snapshot.state == .awaitingOwner, let ownerLink, ownerLink.expiresAt > Date() {
            snapshot.ownerLink = PickyAppControlMessengerSnapshot.OwnerLink(expiresAt: ownerLink.expiresAt, openedOnMac: openedOnMac)
        }
        return snapshot
    }
}
