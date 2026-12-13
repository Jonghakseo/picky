//
//  PickyHubRemoteAccessPresentationTests.swift
//  PickyTests
//

import Foundation
import Speech
import Testing
@testable import Picky

@MainActor
struct PickyHubRemoteAccessPresentationTests {
    private func status(
        enabled: Bool,
        gateway: PickyRemoteGatewayState,
        entranceURL: String?
    ) -> PickyHubRemoteAccessStatus {
        PickyHubRemoteAccessStatus.resolve(
            isEnabled: enabled,
            gatewayState: gateway,
            entranceURL: entranceURL
        )
    }

    @Test func readsAsOffWhateverTheGatewayIsDoingWhenTheSettingIsOff() {
        #expect(status(enabled: false, gateway: .running(port: 17640), entranceURL: "https://mac.ts.net") == .off)
        #expect(status(enabled: false, gateway: .failed("boom"), entranceURL: nil) == .off)
    }

    /// With remote access off the server still runs for this Mac's browser;
    /// the line must not tell the user a phone can reach a loopback address.
    @Test func saysOnlyThisMacCanOpenItWhenRemoteAccessIsOff() {
        let local = PickyHubRemoteAccessStatus.resolve(
            isEnabled: true,
            gatewayState: .running(port: 17640),
            entranceURL: "http://127.0.0.1:17640",
            isLocalOnly: true
        )
        #expect(local == .runningLocalOnly)
        #expect(local.tone == .success)
        #expect(!local.message.contains("127.0.0.1"))
    }

    @Test func treatsTheGapBeforeTheFirstLaunchAsStarting() {
        // Saving the toggle and the launcher's first transition are separate
        // turns; a momentary `stopped` must not read as "off" under a live switch.
        #expect(status(enabled: true, gateway: .stopped, entranceURL: nil) == .starting)
        #expect(status(enabled: true, gateway: .starting, entranceURL: nil) == .starting)
    }

    @Test func separatesRunningWithAnAddressFromRunningWithoutOne() {
        #expect(
            status(enabled: true, gateway: .running(port: 17640), entranceURL: "https://mac.ts.net")
                == .running(address: "https://mac.ts.net")
        )
        #expect(status(enabled: true, gateway: .running(port: 17640), entranceURL: nil) == .runningWithoutAddress)
        #expect(status(enabled: true, gateway: .running(port: 17640), entranceURL: "") == .runningWithoutAddress)
    }

    @Test func aTemporaryAddressOnItsWayIsNotReportedAsMissingSetup() {
        let waiting = PickyHubRemoteAccessStatus.resolve(
            isEnabled: true,
            gatewayState: .running(port: 17640),
            entranceURL: nil,
            isEntranceAddressPending: true
        )
        #expect(waiting == .waitingForAddress)
        #expect(waiting.tone == .neutral)
        #expect(waiting.retryTitle == nil)
    }

    @Test func keepsTheGatewayReasonAndOffersARestartOnlyOnFailure() {
        let failed = status(enabled: true, gateway: .failed("gateway exited with 9"), entranceURL: nil)
        #expect(failed.message == "gateway exited with 9")
        #expect(failed.retryTitle != nil)
        #expect(status(enabled: true, gateway: .running(port: 1), entranceURL: "https://a.b").retryTitle == nil)
        #expect(status(enabled: false, gateway: .stopped, entranceURL: nil).retryTitle == nil)
    }

    @Test func allowsLoopbackPairingWithoutAPublicAddress() {
        #expect(
            PickyHubRemotePairingAvailability.resolve(isRunning: true, isHubConnected: true, entrance: .localOnly, publicURL: nil)
                == .available
        )
        #expect(
            PickyHubRemotePairingAvailability.resolve(isRunning: true, isHubConnected: true, entrance: .tailscale, publicURL: nil)
                == .needsEntrance
        )
        #expect(
            PickyHubRemotePairingAvailability.resolve(isRunning: false, isHubConnected: false, entrance: .localOnly, publicURL: nil)
                == .needsRemoteAccessOn
        )
    }

    /// `hub.pairing.start` is dropped while the socket is down, so the sheet
    /// would sit on "waiting for a code" that nobody asked for.
    @Test func pairingIsUnavailableWhileTheHubSocketIsDown() {
        let availability = PickyHubRemotePairingAvailability.resolve(
            isRunning: true,
            isHubConnected: false,
            entrance: .cloudflare,
            publicURL: "https://picky.example.com"
        )
        #expect(availability == .needsConnection)
        #expect(availability.isAvailable == false)
        #expect(availability.detailKey == "settings.remote.pair.disabledDisconnected")
    }

    @Test func asksForSpeechPermissionOnlyWhileTheAnswerIsStillOpen() {
        #expect(
            PickyHubRemoteSpeechPermission.resolve(readiness: .needsPermission, authorization: .notDetermined)
                == .askOnThisMac
        )
        #expect(
            PickyHubRemoteSpeechPermission.resolve(readiness: .needsPermission, authorization: .denied)
                == .blocked
        )
        // A configured provider or a service problem is not this row's business.
        #expect(PickyHubRemoteSpeechPermission.resolve(readiness: .ready, authorization: .notDetermined) == .hidden)
        #expect(
            PickyHubRemoteSpeechPermission.resolve(readiness: .serviceNotConfigured, authorization: .notDetermined)
                == .hidden
        )
    }

    @Test func prefersTheGatewayPairingURLOverAnythingDerived() {
        let session = PickyRemotePairingSession(
            code: "ABCD1234",
            expiresAt: Date().addingTimeInterval(300),
            url: "https://mac.ts.net/#pair=ABCD1234"
        )
        #expect(
            PickyHubRemotePairingPayload.resolve(
                session: session,
                entrance: .tailscale,
                publicURL: "https://other.ts.net",
                localURL: "http://127.0.0.1:17640"
            ) == "https://mac.ts.net/#pair=ABCD1234"
        )
    }

    @Test func fallsBackToALoopbackPayloadOnlyForTheLocalEntrance() {
        let session = PickyRemotePairingSession(code: "abcd-1234", expiresAt: Date(), url: nil)
        #expect(
            PickyHubRemotePairingPayload.resolve(
                session: session,
                entrance: .localOnly,
                publicURL: nil,
                localURL: "http://127.0.0.1:17640"
            ) == "http://127.0.0.1:17640/#pair=ABCD1234"
        )
        // A tailnet that has not reported a name yet must not hand the phone a
        // loopback address it cannot open.
        #expect(
            PickyHubRemotePairingPayload.resolve(
                session: session,
                entrance: .tailscale,
                publicURL: nil,
                localURL: "http://127.0.0.1:17640"
            ) == nil
        )
    }

    @Test func pointsTheWrittenStepsAtTheEntranceTheUserChose() {
        #expect(
            PickyHubRemotePairingPayload.address(
                entrance: .localOnly,
                publicURL: "https://mac.ts.net",
                localURL: "http://127.0.0.1:17640"
            ) == "http://127.0.0.1:17640"
        )
        #expect(
            PickyHubRemotePairingPayload.address(
                entrance: .cloudflare,
                publicURL: "https://picky.example.com",
                localURL: "http://127.0.0.1:17640"
            ) == "https://picky.example.com"
        )
    }

    // MARK: - Overall line and the Telegram row (docs/remote-messenger-plan.md)

    @Test func theOverallLineFollowsTheGatewayWhicheverChannelNeedsIt() {
        #expect(PickyHubRemoteOverallStatus.resolve(needsGateway: false, gatewayState: .running(port: 1)) == .off)
        #expect(PickyHubRemoteOverallStatus.resolve(needsGateway: true, gatewayState: .stopped) == .starting)
        #expect(PickyHubRemoteOverallStatus.resolve(needsGateway: true, gatewayState: .running(port: 1)) == .running)
        let failed = PickyHubRemoteOverallStatus.resolve(needsGateway: true, gatewayState: .failed("port taken"))
        #expect(failed.message == "port taken")
        #expect(failed.retryTitle != nil)
    }

    @Test func theTelegramRowTrustsTheKeychainAndWaitsForTheGateway() {
        let connected = PickyRemoteMessengerStatus(
            channel: .telegram, state: .connected, account: PickyRemoteMessengerPerson(name: "Bot", username: "bot"),
            owner: PickyRemoteMessengerOwner(name: "Jong", username: nil, approvedAt: Date()), candidates: [], failure: nil
        )
        // Turned off: whatever the gateway last said.
        #expect(PickyHubRemoteMessengerLine.resolve(isEnabled: false, hasToken: true, gatewayState: .running(port: 1), status: connected) == .off)
        // A token removed a moment ago is what the user sees, not the gateway's stale report.
        #expect(PickyHubRemoteMessengerLine.resolve(isEnabled: true, hasToken: false, gatewayState: .running(port: 1), status: connected) == .tokenRequired)
        // No gateway report yet, or the gateway still starting: connecting, never a failure of its own.
        #expect(PickyHubRemoteMessengerLine.resolve(isEnabled: true, hasToken: true, gatewayState: .starting, status: nil) == .connecting)
        #expect(PickyHubRemoteMessengerLine.resolve(isEnabled: true, hasToken: true, gatewayState: .failed("x"), status: connected) == .connecting)
        // The owner without a username is shown by name.
        #expect(PickyHubRemoteMessengerLine.resolve(isEnabled: true, hasToken: true, gatewayState: .running(port: 1), status: connected) == .connected(owner: "Jong"))
    }

    @Test func onlyAFailureTheTokenCannotFixOffersARestart() {
        #expect(PickyHubRemoteMessengerLine.failed(.unauthorized).retryTitle == nil)
        #expect(PickyHubRemoteMessengerLine.failed(.invalidCredential).retryTitle == nil)
        #expect(PickyHubRemoteMessengerLine.failed(.failed).retryTitle != nil)
        #expect(PickyHubRemoteMessengerLine.reconnecting(.network).retryTitle == nil)
        #expect(PickyHubRemoteMessengerLine.awaitingOwner(bot: nil).acceptsConnectionCode)
        #expect(!PickyHubRemoteMessengerLine.connected(owner: "x").acceptsConnectionCode)
    }

    /// A quiet device within 14 days of its inactivity revocation gets a line with the whole days left (at least 1); one
    /// further off, one connected now, and one from a gateway that sends no time do not (decision 28).
    @Test func marksADeviceCloseToItsInactivityRevocation() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let day: TimeInterval = 86_400
        func device(in interval: TimeInterval?, online: Bool = false) -> PickyRemoteDevice {
            PickyRemoteDevice(
                id: "dev", name: "Phone", createdAt: now.addingTimeInterval(-90 * day), lastSeenAt: nil, online: online,
                pushEnabled: false, autoRevokeAt: interval.map { now.addingTimeInterval($0) }
            )
        }
        #expect(PickyHubRemoteDeviceFormatter.autoRevokeDays(device(in: 13.2 * day), now: now) == 14)
        #expect(PickyHubRemoteDeviceFormatter.autoRevokeDays(device(in: 14 * day), now: now) == 14)
        #expect(PickyHubRemoteDeviceFormatter.autoRevokeDays(device(in: 2 * 3600), now: now) == 1)
        #expect(PickyHubRemoteDeviceFormatter.autoRevokeDays(device(in: 0), now: now) == 1)
        #expect(PickyHubRemoteDeviceFormatter.autoRevokeDays(device(in: 15 * day), now: now) == nil)
        #expect(PickyHubRemoteDeviceFormatter.autoRevokeDays(device(in: 3 * day, online: true), now: now) == nil)
        #expect(PickyHubRemoteDeviceFormatter.autoRevokeDays(device(in: nil), now: now) == nil)
    }
}
