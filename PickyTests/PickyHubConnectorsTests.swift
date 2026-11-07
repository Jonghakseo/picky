//
//  PickyHubConnectorsTests.swift
//  PickyTests
//
//  The Services section of the Hub Plugins page: the daemon's connector
//  messages (the shared fixtures), what a card shows for each state, and how the
//  view model drives a connect, a cancel, and a disconnect through agentd.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubConnectorsTests {
    // MARK: - Wire contract

    @Test func connectCommandFixturesDecodeAndEncodeWithTheirServices() throws {
        let urls = try fixtureURLs(in: "contracts/protocol")
        func command(_ name: String) throws -> PickyCommandEnvelope {
            let url = try #require(urls.first { $0.lastPathComponent == name })
            return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyCommandEnvelope.self, from: Data(contentsOf: url))
        }

        let google = try command("connect-connector.request.json")
        #expect(google.type == .connectConnector)
        #expect(google.connectorId == .google)
        #expect(google.googleServices == [.calendar, .docs, .drive])
        #expect(try command("connect-connector-notion.request.json").googleServices == nil)
        #expect(try command("cancel-connector-sign-in.request.json").type == .cancelConnectorSignIn)
        #expect(try command("disconnect-connector.request.json").type == .disconnectConnector)
        #expect(try command("list-connectors.request.json").connectorId == nil)
        let settings = try command("update-connector-settings.request.json")
        #expect(settings.type == .updateConnectorSettings)
        #expect(settings.connectorId == .gmail)
        #expect(settings.confirmGmail == true)
        let gmailClient = try command("set-gmail-client.request.json")
        #expect(gmailClient.type == .setGmailClient)
        #expect(gmailClient.clientJson?.contains("apps.googleusercontent.com") == true)

        // What the app sends carries the same fields the daemon's schema reads.
        let sent = PickyCommandEnvelope(type: .connectConnector, connectorId: .google, googleServices: [.calendar, .docs])
        let object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(sent)) as? [String: Any])
        #expect(object["type"] as? String == "connectConnector")
        #expect(object["connectorId"] as? String == "google")
        #expect(object["googleServices"] as? [String] == ["calendar", "docs"])
        let file = PickyCommandEnvelope(type: .setGmailClient, clientJson: "{}")
        let fileObject = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(file)) as? [String: Any])
        #expect(fileObject["clientJson"] as? String == "{}")
    }

    @Test func connectorEventFixturesDecodeToTheirPayloads() throws {
        let urls = try fixtureURLs(in: "contracts/protocol")
        func event(_ name: String) throws -> PickyEvent {
            let url = try #require(urls.first { $0.lastPathComponent == name })
            return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: url)).event
        }

        guard case .connectorList(let list) = try event("connector-list.event.json") else { Issue.record("not a connectorList"); return }
        #expect(list.connectors.map(\.id) == [.notion, .google, .gmail])
        #expect(list.connectors[0].toolCount == 14)
        #expect(list.connectors[1].state == .partial)
        #expect(list.connectors[1].granted == [.calendar, .docs])
        #expect(list.connectors[1].requested == [.calendar, .docs, .drive])
        #expect(list.connectors[2].confirmGmail == true)
        #expect(list.connectors[2].clientConfigured == true)
        #expect(list.connectors[2].clientProjectId == "picky-gmail-4821")
        #expect(list.connectors[0].confirmGmail == nil)

        guard case .connectorList(let moved) = try event("connector-list-gmail-moved.event.json") else { Issue.record("not a connectorList"); return }
        #expect(moved.connectors[2].needsReauthConnectionMoved)
        #expect(moved.connectors[2].clientConfigured == false)
        #expect(moved.connectors[1].legacyGmailGrant == true)
        #expect(list.connectors[1].legacyGmailGrant == nil)

        guard case .connectorOperationCompleted(let wrongFile) = try event("connector-operation-set-client-failed.event.json") else { Issue.record("not an operation"); return }
        #expect(wrongFile.operation == .setClient)
        #expect(wrongFile.connectorId == .gmail)
        #expect(wrongFile.code == .wrongClientType)

        guard case .connectorList(let unavailable) = try event("connector-list-unavailable.event.json") else { Issue.record("not a connectorList"); return }
        #expect(unavailable.connectors[0].state == .needsReauth)
        #expect(unavailable.connectors[1].state == .unavailable)
        #expect(unavailable.connectors[1].reason == .clientNotConfigured)

        guard case .connectorList(let changed) = try event("connector-list-services-changed.event.json") else { Issue.record("not a connectorList"); return }
        #expect(changed.connectors[1].state == .needsReauth)
        #expect(changed.connectors[1].needsReauthChangedServices)
        #expect(changed.connectors[1].requested == [.calendar])
        #expect(list.connectors[1].needsReauthChangedServices == false)

        guard case .connectorOperationCompleted(let failed) = try event("connector-operation-failed.event.json") else { Issue.record("not an operation"); return }
        #expect(failed.ok == false)
        #expect(failed.code == .timeout)

        guard case .connectorAuthUrlRequested(let auth) = try event("connector-auth-url-requested.event.json") else { Issue.record("not an auth url"); return }
        #expect(auth.connectorId == .google)
        #expect(URL(string: auth.url)?.scheme == "https")

        guard case .connectorsChanged(let connectorId) = try event("connectors-changed.event.json") else { Issue.record("not a change"); return }
        #expect(connectorId == .notion)
    }

    @Test func aNewerDaemonsUnknownConnectorOrStateDoesNotBreakTheList() throws {
        let json = """
        {"id":"e1","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-10-31T00:00:00.000Z","type":"connectorList","commandId":"c1","ok":true,
         "connectors":[{"id":"slack","state":"connected"},{"id":"notion","state":"rate-limited","unavailableReason":"somethingNew"},{"id":"google","state":"connected"}]}
        """
        let event = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8)).event

        guard case .connectorList(let list) = event else { Issue.record("not a connectorList"); return }
        #expect(list.connectors.map(\.id) == [.notion, .google])
        #expect(list.connectors[0].state == .unavailable)
        #expect(list.connectors[0].reason == nil)
    }

    // MARK: - Cards

    @Test func eachStateOffersTheActionsThatFitIt() {
        func actions(_ status: PickyConnectorStatus, connecting: Bool = false) -> [PickyConnectorCardPresentation.Action] {
            PickyConnectorCardPresentation.make(status, isConnecting: connecting).actions
        }

        #expect(actions(Self.status(.notion, .disconnected)) == [.connect])
        #expect(actions(Self.status(.google, .connecting)) == [.connect, .cancel])
        #expect(actions(Self.status(.google, .disconnected), connecting: true) == [.connect, .cancel])
        #expect(actions(Self.status(.notion, .connected, toolCount: 14)) == [.viewTools, .disconnect])
        #expect(actions(Self.status(.google, .connected, granted: ["calendar"])) == [.viewTools, .changeServices, .disconnect])
        #expect(actions(Self.status(.google, .partial, granted: ["calendar"], requested: ["calendar", "docs"])) == [.requestAgain, .disconnect])
        #expect(actions(Self.status(.notion, .needsReauth)) == [.reconnect, .disconnect])
    }

    @Test func connectedGoogleShowsTheAccountAndItsWorkspaceItemsButNeverGmail() {
        // An older sign-in may still list Gmail; the Workspace card does not offer it any more.
        let card = PickyConnectorCardPresentation.make(
            Self.status(.google, .connected, account: "me@example.com", granted: ["calendar", "docs", "drive", "gmail"]),
            isConnecting: false
        )

        #expect(card.stateLabel?.text == "me@example.com")
        #expect(card.stateLabel?.accessibilityText.contains("me@example.com") == true)
        #expect(card.stateLabel?.tone == .success)
        #expect(card.services == [.calendar, .docs, .drive])
        #expect(card.gmailConfirmation == nil)
        #expect(card.statusLine == nil)
    }

    @Test func theGmailConfirmationSwitchIsOnTheGmailCardWhileGmailIsConnected() {
        func switchState(_ status: PickyConnectorStatus) -> Bool? {
            PickyConnectorCardPresentation.make(status, isConnecting: false).gmailConfirmation
        }

        #expect(switchState(Self.status(.gmail, .connected, account: "me@gmail.com", confirmGmail: false, clientConfigured: true)) == false)
        #expect(switchState(Self.status(.gmail, .connected, account: "me@gmail.com", confirmGmail: true, clientConfigured: true)) == true)
        // A daemon that did not say counts as on, the safer reading.
        #expect(switchState(Self.status(.gmail, .connected, clientConfigured: true)) == true)
        // Nothing to confirm before connecting, and on the other cards.
        #expect(switchState(Self.status(.gmail, .disconnected, confirmGmail: true, clientConfigured: true)) == nil)
        #expect(switchState(Self.status(.google, .connected, granted: ["calendar"], confirmGmail: true)) == nil)
        #expect(switchState(Self.status(.notion, .connected, toolCount: 3)) == nil)
    }

    @Test func gmailOffersTheSetupUntilAClientIsSavedAndThenAPlainConnect() {
        let fresh = PickyConnectorCardPresentation.make(Self.status(.gmail, .disconnected, clientConfigured: false), isConnecting: false)
        #expect(fresh.actions == [.setUp])
        #expect(fresh.note == L10n.t("hub.connectors.gmail.note"))
        #expect(fresh.meta == nil)

        let ready = PickyConnectorCardPresentation.make(Self.status(.gmail, .disconnected, clientConfigured: true, clientProjectId: "picky-gmail-4821"), isConnecting: false)
        #expect(ready.actions == [.connect, .changeClient])
        #expect(ready.note == nil)
        #expect(ready.meta == L10n.t("hub.connectors.gmail.meta.project", "picky-gmail-4821"))

        let connected = PickyConnectorCardPresentation.make(Self.status(.gmail, .connected, account: "me@gmail.com", clientConfigured: true), isConnecting: false)
        #expect(connected.actions == [.viewTools, .disconnect])
        #expect(connected.stateLabel?.text == "me@gmail.com")
        #expect(connected.services.isEmpty)
    }

    @Test func gmailSignInWarnsAboutGooglesUnverifiedAppPageWithTheUsersProject() {
        let card = PickyConnectorCardPresentation.make(Self.status(.gmail, .disconnected, clientConfigured: true, clientProjectId: "picky-gmail-4821"), isConnecting: true)
        #expect(card.actions == [.connect, .cancel])
        #expect(card.statusLine?.message == L10n.t("hub.connectors.gmail.status.connecting.project", "picky-gmail-4821"))
    }

    @Test func gmailThatStoppedWorkingSaysWhyAndOffersTheSetupAgain() {
        let moved = PickyConnectorCardPresentation.make(Self.status(.gmail, .needsReauth, needsReauthReason: "connectionMoved", clientConfigured: false), isConnecting: false)
        #expect(moved.statusLine?.message == L10n.t("hub.connectors.gmail.status.moved"))
        #expect(moved.actions == [.setUp])

        let rejected = PickyConnectorCardPresentation.make(Self.status(.gmail, .needsReauth, account: "me@gmail.com", needsReauthReason: "clientRejected", clientConfigured: true), isConnecting: false)
        #expect(rejected.statusLine?.message == L10n.t("hub.connectors.gmail.status.clientRejected"))
        #expect(rejected.actions == [.setUp, .disconnect])

        // A plain expiry only needs the same client signed in again.
        let expired = PickyConnectorCardPresentation.make(Self.status(.gmail, .needsReauth, account: "me@gmail.com", clientConfigured: true), isConnecting: false)
        #expect(expired.actions == [.reconnect, .disconnect])
        #expect(expired.statusLine?.message == L10n.t("hub.connectors.status.needsReauth", "Gmail"))
    }

    @Test func gmailWithOnlyOneItemAllowedSaysSoAndOffersToRequestAgain() {
        let card = PickyConnectorCardPresentation.make(
            Self.status(.gmail, .partial, account: "me@gmail.com", granted: [], requested: ["gmail"], confirmGmail: true, clientConfigured: true),
            isConnecting: false
        )
        #expect(card.statusLine?.message == L10n.t("hub.connectors.gmail.status.partial"))
        #expect(card.statusLine?.tone == .warning)
        #expect(card.actions == [.requestAgain, .disconnect])
        #expect(card.gmailConfirmation == nil)
        // Not drawn as connected: a warning that names the account and reads as unusable, and no pressable examples.
        #expect(card.stateLabel?.tone == .warning)
        #expect(card.stateLabel?.systemImage == "exclamationmark.triangle.fill")
        #expect(card.stateLabel?.text == "me@gmail.com")
        #expect(card.stateLabel?.accessibilityText == L10n.t("hub.connectors.gmail.state.partial.account", "me@gmail.com"))
        #expect(card.examples?.availability == .afterReconnecting)
        #expect(card.examples?.isPressable == false)
    }

    @Test func reconnectingWorkspaceCountsAnOldGmailGrantAsSomethingGivenUp() {
        let workspace = Self.status(.google, .connected, granted: ["calendar", "docs", "drive"], legacyGmailGrant: true)
        let connected = PickyHubConnectorsSection.connectedGoogleServices(google: workspace)
        #expect(connected.contains(.gmail))

        // Without the old grant, nothing is given up.
        let plain = PickyHubConnectorsSection.connectedGoogleServices(google: Self.status(.google, .connected, granted: ["calendar", "docs", "drive"]))
        #expect(PickyHubGoogleConnectDialog.notice(connected: plain, selection: PickyGoogleService.defaultSelection) == nil)
        // An expired Workspace sign-in has nothing left to revoke.
        let expired = Self.status(.google, .needsReauth, granted: ["calendar"], legacyGmailGrant: true)
        #expect(PickyHubConnectorsSection.connectedGoogleServices(google: expired).isEmpty)
    }

    @Test func theGoogleDialogSaysWhyTheConnectionEndsFirst() {
        typealias Dialog = PickyHubGoogleConnectDialog
        let legacy: [PickyGoogleService] = [.calendar, .docs, .drive, .gmail]
        // Keeping every Workspace item: only the old Gmail grant is revoked, and the notice says so.
        #expect(Dialog.notice(connected: legacy, selection: PickyGoogleService.defaultSelection) == .legacyGmail)
        // Removing an item is the user's own choice and the notice that names it wins.
        #expect(Dialog.notice(connected: legacy, selection: [.calendar]) == .narrow)
        #expect(Dialog.notice(connected: [.calendar, .docs], selection: [.calendar]) == .narrow)
        #expect(Dialog.notice(connected: [.calendar], selection: [.calendar, .docs]) == nil)
        #expect(Dialog.notice(connected: [], selection: [.calendar]) == nil)
    }

    @Test func whileASetupPickleWorksTheGmailCardOnlyPointsToIt() {
        let working = PickyConnectorCardPresentation.make(Self.status(.gmail, .disconnected, clientConfigured: false), isConnecting: false, isSetupPickleWorking: true)
        #expect(working.actions == [.openSetupPickle])
        #expect(working.stateLabel?.text == L10n.t("hub.connectors.gmail.state.pickle"))
        // Once Gmail is connected the Pickle no longer matters to the card.
        let done = PickyConnectorCardPresentation.make(Self.status(.gmail, .connected, account: "me@gmail.com", clientConfigured: true), isConnecting: false, isSetupPickleWorking: true)
        #expect(done.actions == [.viewTools, .disconnect])
    }

    @Test func partialGoogleNamesTheItemsTheUserDidNotAllow() {
        let card = PickyConnectorCardPresentation.make(
            Self.status(.google, .partial, account: "me@example.com", granted: ["calendar", "docs"], requested: ["calendar", "docs", "drive"]),
            isConnecting: false
        )

        #expect(card.statusLine?.tone == .warning)
        #expect(card.statusLine?.message == L10n.t("hub.connectors.status.partial", PickyGoogleService.drive.title))
        #expect(card.services == [.calendar, .docs])
    }

    @Test func aBuildWithoutAGoogleClientExplainsItselfAndDisablesConnect() {
        let card = PickyConnectorCardPresentation.make(Self.status(.google, .unavailable, reason: "clientNotConfigured"), isConnecting: false)

        #expect(card.statusLine == .init(tone: .warning, message: L10n.t("hub.connectors.status.unavailable.client")))
        #expect(card.actions == [.connect])
        #expect(card.actionsEnabled == false)
    }

    @Test func expiredLoginAsksToReconnectAndEveryStatusHasAnIconAndWords() {
        let expired = PickyConnectorCardPresentation.make(Self.status(.notion, .needsReauth), isConnecting: false)
        let waiting = PickyConnectorCardPresentation.make(Self.status(.google, .disconnected), isConnecting: true)

        #expect(expired.statusLine?.tone == .warning)
        #expect(expired.stateLabel?.text == L10n.t("hub.connectors.state.needsReauth"))
        #expect(waiting.statusLine?.message == L10n.t("hub.mcp.signingIn"))
        for label in [expired.stateLabel, waiting.stateLabel] {
            #expect(label?.systemImage.isEmpty == false)
            #expect(label?.text.isEmpty == false)
        }
    }

    @Test func endingTheSignInToChangeItemsSaysSoInsteadOfExpired() {
        let changed = PickyConnectorCardPresentation.make(
            Self.status(.google, .needsReauth, account: "me@example.com", granted: ["calendar", "gmail"], requested: ["calendar"], needsReauthReason: "servicesChanged"),
            isConnecting: false
        )
        let expired = PickyConnectorCardPresentation.make(Self.status(.google, .needsReauth, account: "me@example.com"), isConnecting: false)

        #expect(changed.statusLine?.message == L10n.t("hub.connectors.status.needsReauth.servicesChanged"))
        #expect(expired.statusLine?.message == L10n.t("hub.connectors.status.needsReauth", "Google Workspace"))
        #expect(changed.actions == [.reconnect, .disconnect])
    }

    @Test func theDialogWarnsOnlyWhenAConnectedItemIsDropped() {
        typealias Dialog = PickyHubGoogleConnectDialog
        #expect(Dialog.dropsConnectedService(connected: [.calendar, .docs], selection: [.calendar]))
        #expect(!Dialog.dropsConnectedService(connected: [.calendar], selection: [.calendar, .docs]))
        #expect(!Dialog.dropsConnectedService(connected: [], selection: [.calendar]))
    }

    // MARK: - Example requests

    @Test func examplesArePressableOnlyWhileTheSignInIsLive() {
        func examples(_ status: PickyConnectorStatus, connecting: Bool = false) -> PickyConnectorCardPresentation.Examples? {
            PickyConnectorCardPresentation.make(status, isConnecting: connecting).examples
        }

        #expect(examples(Self.status(.notion, .connected, toolCount: 3))?.isPressable == true)
        #expect(examples(Self.status(.google, .connected, granted: ["calendar", "docs"]))?.isPressable == true)
        #expect(examples(Self.status(.google, .partial, granted: ["calendar"], requested: ["calendar", "docs"]))?.isPressable == true)
        // Before connecting, while waiting for the browser, and after the sign-in expired they only explain.
        #expect(examples(Self.status(.notion, .disconnected))?.availability == .afterConnecting)
        #expect(examples(Self.status(.google, .disconnected), connecting: true)?.availability == .afterConnecting)
        #expect(examples(Self.status(.google, .needsReauth, granted: ["calendar"]))?.availability == .afterReconnecting)
        for status in [Self.status(.notion, .disconnected), Self.status(.google, .needsReauth)] {
            #expect(examples(status)?.isPressable == false)
        }
        // A build that cannot connect has nothing to preview.
        #expect(examples(Self.status(.google, .unavailable, reason: "clientNotConfigured")) == nil)
    }

    @Test func googleExamplesNeverAskForSomethingTheUserDidNotAllow() {
        func keys(_ granted: [String]) -> [String] {
            let status = Self.status(.google, .connected, granted: granted)
            return PickyConnectorCardPresentation.make(status, isConnecting: false).examples?.prompts.map(\.key) ?? []
        }

        #expect(keys(["calendar", "docs", "drive", "gmail"]) == [
            "hub.connectors.example.google.calendarDocs",
            "hub.connectors.example.google.sheetReport",
        ])
        // No documents or sheets: the sheet and document examples drop out.
        #expect(keys(["calendar", "gmail"]) == [
            "hub.connectors.example.google.freeTime",
            "hub.connectors.example.google.createEvent",
        ])
        // Gmail examples belong to the Gmail card now.
        #expect(keys(["gmail"]).isEmpty)
        #expect(keys(["drive"]) == ["hub.connectors.example.google.driveSave"])
        #expect(keys([]).isEmpty)
        let gmail = PickyConnectorCardPresentation.make(Self.status(.gmail, .connected, clientConfigured: true), isConnecting: false).examples
        #expect(gmail?.isPressable == true)
        #expect(gmail?.prompts.map(\.key) == ["hub.connectors.example.google.gmailReplies", "hub.connectors.example.gmail.findInvoice"])
    }

    @Test func theServicesTabCountsOnlyServicesThatAreSignedIn() async {
        let client = ConnectorFakeClient(statuses: [
            Self.status(.notion, .connected, toolCount: 3),
            Self.status(.google, .needsReauth, account: "me@example.com"),
        ])
        let model = PickyHubConnectorsViewModel(client: client)
        await model.refresh()
        #expect(model.connectedCount == 1)
    }

    @Test func reopeningThePageShowsTheLastListAtOnceAndThenTheDaemonsAnswer() async throws {
        let suite = "PickyHubConnectorsTests.cache.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let client = ConnectorFakeClient(statuses: [
            Self.status(.notion, .connected, toolCount: 3),
            Self.status(.google, .connected, account: "me@example.com", granted: ["calendar"]),
        ])
        let first = PickyHubConnectorsViewModel(client: client, openURL: { _ in }, cache: .userDefaults(defaults))
        #expect(!first.hasLoaded)
        await first.revalidateIfNeeded()

        // The next page open draws the saved cards before asking the daemon.
        client.statuses = [Self.status(.notion, .disconnected), Self.status(.google, .needsReauth, account: "me@example.com")]
        let sentBefore = client.sent.count
        let reopened = PickyHubConnectorsViewModel(client: client, openURL: { _ in }, cache: .userDefaults(defaults))
        #expect(reopened.hasLoaded)
        #expect(reopened.status(of: .google).account == "me@example.com")
        #expect(reopened.status(of: .notion).state == .connected)
        #expect(client.sent.count == sentBefore)

        await reopened.revalidateIfNeeded()
        #expect(reopened.status(of: .notion).state == .disconnected)
        #expect(reopened.status(of: .google).state == .needsReauth)
        #expect(PickyHubConnectorsViewModel(client: client, openURL: { _ in }, cache: .userDefaults(defaults)).status(of: .notion).state == .disconnected)
    }

    @Test func aFailedOperationShowsItsMessageInsteadOfTheStateNotice() {
        let card = PickyConnectorCardPresentation.make(Self.status(.notion, .needsReauth), isConnecting: false, feedbackError: "boom")

        #expect(card.statusLine == .init(tone: .error, message: "boom"))
    }

    // MARK: - Connect, cancel, disconnect

    @Test func connectingGoogleSendsTheChosenItemsOpensTheBrowserAndShowsTheNewState() async {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.google, .disconnected)])
        client.connectResult = .success(Self.status(.google, .connected, account: "me@example.com", granted: ["calendar", "docs"]))
        var opened: [URL] = []
        let model = PickyHubConnectorsViewModel(client: client, openURL: { opened.append($0) })
        await model.refresh()

        await model.connect(.google, googleServices: [.calendar, .docs])

        let connect = client.sent.first { $0.type == .connectConnector }
        #expect(connect?.connectorId == .google)
        #expect(connect?.googleServices == [.calendar, .docs])
        #expect(opened.map(\.host) == ["accounts.google.com"])
        #expect(model.status(of: .google).state == .connected)
        #expect(model.errors.isEmpty)
        #expect(model.connectingIDs.isEmpty)
    }

    @Test func turningTheGmailConfirmationOnSendsTheChoiceAndShowsTheSavedValue() async {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.gmail, .connected, confirmGmail: false, clientConfigured: true)])
        let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
        await model.refresh()
        #expect(model.presentation(for: .gmail).gmailConfirmation == false)

        await model.setGmailConfirmation(true)

        let update = client.sent.first { $0.type == .updateConnectorSettings }
        #expect(update?.connectorId == .gmail)
        #expect(update?.confirmGmail == true)
        #expect(model.presentation(for: .gmail).gmailConfirmation == true)
        #expect(model.errors.isEmpty)
    }

    @Test func aRejectedGmailConfirmationChangePutsTheSwitchBackAndSaysSo() async {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.gmail, .connected, confirmGmail: false, clientConfigured: true)])
        client.settingsError = "no connectors here"
        let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
        await model.refresh()

        await model.setGmailConfirmation(true)

        #expect(model.presentation(for: .gmail).gmailConfirmation == false)
        #expect(model.errors[.gmail] == L10n.t("hub.connectors.error.confirmGmail", "no connectors here"))
    }

    @Test func aGmailClientFileGoesToAgentdAndAWrongKindIsExplained() async {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.gmail, .disconnected, clientConfigured: false)])
        client.gmailClientResult = .failure(code: "wrongClientType", message: "web client")
        let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
        await model.refresh()

        #expect(await model.setGmailClient(fileText: "{\"web\":{}}") == .rejected(L10n.t("hub.connectors.gmail.file.wrongType")))
        #expect(client.sent.last { $0.type == .setGmailClient }?.clientJson == "{\"web\":{}}")

        client.gmailClientResult = .success(Self.status(.gmail, .disconnected, clientConfigured: true, clientProjectId: "picky-gmail-4821"))
        #expect(await model.setGmailClient(fileText: "{\"installed\":{}}") == .saved(projectId: "picky-gmail-4821"))
        #expect(model.presentation(for: .gmail).actions == [.connect, .changeClient])
    }

    @Test func aSetupPickleThatStartsIsShownUntilGmailConnects() async {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.gmail, .disconnected, clientConfigured: false)])
        let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
        model.isPickleWorking = { $0 == "pickle-1" }
        await model.refresh()

        await model.startGmailSetupPickle { "pickle-1" }
        #expect(model.presentation(for: .gmail).actions == [.openSetupPickle])

        client.statuses[1] = Self.status(.gmail, .connected, account: "me@gmail.com", clientConfigured: true)
        await model.refresh()
        #expect(model.gmailSetupPickleID == nil)
        #expect(model.presentation(for: .gmail).actions == [.viewTools, .disconnect])
    }

    @Test func notionConnectsWithoutAGoogleItemList() async {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.google, .disconnected)])
        client.connectResult = .success(Self.status(.notion, .connected, toolCount: 3))
        let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
        await model.refresh()

        await model.connect(.notion, googleServices: [.gmail])

        #expect(client.sent.first { $0.type == .connectConnector }?.googleServices == nil)
    }

    @Test func cancellingTheBrowserWaitEndsTheConnectWithoutAnError() async throws {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.google, .disconnected)])
        client.holdConnectUntilCancelled = true
        let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
        await model.refresh()

        let connect = Task { await model.connect(.google, googleServices: [.calendar]) }
        try await waitUntil { model.connectingIDs == [.google] && client.sent.contains { $0.type == .connectConnector } }
        #expect(model.presentation(for: .google).actions == [.connect, .cancel])
        await model.cancelConnect(.google)
        await connect.value

        #expect(client.sent.contains { $0.type == .cancelConnectorSignIn && $0.connectorId == .google })
        #expect(model.connectingIDs.isEmpty)
        #expect(model.errors[.google] == nil)
    }

    @Test func aSignInThatCannotHappenOrEndedWithoutApprovalTellsTheUser() async {
        let cases = [
            ("timeout", "hub.connectors.error.timeout"),
            ("denied", "hub.connectors.error.denied"),
            ("clientNotConfigured", "hub.connectors.status.unavailable.client"),
            ("secretStoreUnavailable", "hub.connectors.status.unavailable.secretStore"),
        ]
        for (code, key) in cases {
            let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.google, .disconnected)])
            client.connectResult = .failure(code: code, message: "detail")
            let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
            await model.refresh()

            await model.connect(.google)

            #expect(model.errors[.google] == L10n.t(key))
            #expect(model.presentation(for: .google).statusLine?.tone == .error)
        }
    }

    @Test func anUnexplainedFailureNeverShowsTheDaemonsEnglishDetail() async {
        for code in ["failed", "somethingNewer"] {
            let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.google, .disconnected)])
            client.connectResult = .failure(code: code, message: "ECONNRESET at token endpoint")
            let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
            await model.refresh()

            await model.connect(.google)

            #expect(model.errors[.google] == L10n.t("hub.connectors.error.connect"))
            #expect(model.errors[.google]?.contains("ECONNRESET") == false)
        }
    }

    @Test func aBrowserPageOpensOnlyForASignInThisAppStartedAndOnlyOverHTTPS() async throws {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.google, .disconnected)])
        var opened: [URL] = []
        let model = PickyHubConnectorsViewModel(client: client, openURL: { opened.append($0) })
        await model.refresh()

        client.announceAuthURL("https://accounts.google.com/o/oauth2/v2/auth", for: .google)
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(opened.isEmpty)

        client.holdConnectUntilCancelled = true
        let connect = Task { await model.connect(.google) }
        try await waitUntil { model.connectingIDs == [.google] && client.sent.contains { $0.type == .connectConnector } }
        client.announceAuthURL("file:///etc/passwd", for: .google)
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(opened.map(\.scheme) == ["https"])
        await model.cancelConnect(.google)
        await connect.value
    }

    @Test func disconnectingRefreshesTheCardAndReportsAFailure() async {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .connected, toolCount: 3), Self.status(.google, .connected, granted: ["calendar"])])
        let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
        await model.refresh()

        client.statuses = [Self.status(.notion, .connected, toolCount: 3), Self.status(.google, .disconnected)]
        await model.disconnect(.google)
        #expect(client.sent.last { $0.type == .disconnectConnector }?.connectorId == .google)
        #expect(model.status(of: .google).state == .disconnected)
        #expect(model.errors.isEmpty)

        client.disconnectError = "Keychain is locked"
        await model.disconnect(.notion)
        #expect(model.errors[.notion] == L10n.t("hub.connectors.error.disconnect", "Keychain is locked"))
        #expect(model.busyIDs.isEmpty)
    }

    @Test func aChangeAnnouncedByTheDaemonRefreshesTheListOnceItHasLoaded() async throws {
        let client = ConnectorFakeClient(statuses: [Self.status(.notion, .disconnected), Self.status(.google, .connected, granted: ["calendar"])])
        let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })
        client.announceChange()
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(client.sent.isEmpty)

        await model.refresh()
        // The login expired: the daemon's refresh found out and announces it.
        client.statuses = [Self.status(.notion, .disconnected), Self.status(.google, .needsReauth)]
        client.announceChange()

        try await waitUntil { model.status(of: .google).state == .needsReauth }
    }

    @Test func notionToolsAreFoundByTheServersURLWhateverItIsCalled() async {
        let client = ConnectorFakeClient(statuses: [])
        client.mcpTransport = "https://mcp.notion.com/mcp/"
        let model = PickyHubConnectorsViewModel(client: client, openURL: { _ in })

        let server = await model.notionServer()

        #expect(server?.transport == "https://mcp.notion.com/mcp/")
        #expect(model.errors[.notion] == nil)

        client.mcpTransport = "https://example.com/mcp"
        #expect(await model.notionServer() == nil)
        #expect(model.errors[.notion] == L10n.t("hub.connectors.error.tools"))
    }

    // MARK: - Helpers

    private func waitUntil(timeoutMs: Int = 2_000, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1_000)
        while !condition() {
            if Date() > deadline {
                Issue.record("Timed out waiting for condition")
                return
            }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    static func status(
        _ id: PickyConnectorID,
        _ state: PickyConnectorState,
        account: String? = nil,
        granted: [String]? = nil,
        requested: [String]? = nil,
        toolCount: Int? = nil,
        reason: String? = nil,
        needsReauthReason: String? = nil,
        confirmGmail: Bool? = nil,
        clientConfigured: Bool? = nil,
        clientProjectId: String? = nil,
        legacyGmailGrant: Bool? = nil
    ) -> PickyConnectorStatus {
        PickyConnectorStatus(
            id: id,
            state: state,
            account: account,
            grantedServices: granted,
            requestedServices: requested ?? granted,
            confirmGmail: confirmGmail,
            clientConfigured: clientConfigured,
            clientProjectId: clientProjectId,
            toolCount: toolCount,
            unavailableReason: reason,
            error: nil,
            needsReauthReason: needsReauthReason,
            legacyGmailGrant: legacyGmailGrant
        )
    }
}

/// Answers connector commands the way agentd does, on every open event stream.
@MainActor
private final class ConnectorFakeClient: PickyAgentClient {
    enum ConnectResult {
        case success(PickyConnectorStatus)
        case failure(code: String, message: String)
    }

    private(set) var sent: [PickyCommandEnvelope] = []
    var statuses: [PickyConnectorStatus]
    var connectResult: ConnectResult = .success(PickyHubConnectorsTests.status(.google, .connected))
    var gmailClientResult: ConnectResult = .success(PickyHubConnectorsTests.status(.gmail, .disconnected, clientConfigured: true))
    /// Leaves a connect unanswered, as agentd does while it waits for the browser, until a cancel arrives.
    var holdConnectUntilCancelled = false
    var disconnectError: String?
    /// Makes `updateConnectorSettings` answer `ok: false` with this message.
    var settingsError: String?
    var mcpTransport = "https://mcp.notion.com/mcp"
    private var pendingConnectID: String?
    private var continuations: [AsyncStream<PickyClientEvent>.Continuation] = []

    init(statuses: [PickyConnectorStatus]) {
        self.statuses = statuses
    }

    var events: AsyncStream<PickyClientEvent> {
        AsyncStream { continuations.append($0) }
    }

    func connect() async {}
    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        throw PickyAgentClientError.disconnected
    }
    func disconnect() {}

    func send(_ command: PickyCommandEnvelope) async throws {
        sent.append(command)
        guard let connectorId = command.connectorId else {
            switch command.type {
            case .listConnectors:
                yield(.connectorList(PickyConnectorListEvent(commandId: command.id, ok: true, connectors: statuses, errorMessage: nil)))
            case .setGmailClient:
                switch gmailClientResult {
                case .success(let status):
                    if let index = statuses.firstIndex(where: { $0.id == .gmail }) { statuses[index] = status }
                    yield(.connectorOperationCompleted(PickyConnectorOperationCompletedEvent(requestId: command.id, operation: .setClient, connectorId: .gmail, ok: true, errorCode: nil, errorMessage: nil, connector: status)))
                case .failure(let code, let message):
                    yield(.connectorOperationCompleted(PickyConnectorOperationCompletedEvent(requestId: command.id, operation: .setClient, connectorId: .gmail, ok: false, errorCode: code, errorMessage: message, connector: nil)))
                }
            case .listMcpServers:
                yield(.mcpServerList(PickyMcpServerListEvent(commandId: command.id, ok: true, configPath: nil, servers: [Self.notionServer(transport: mcpTransport)], configErrors: [], errorMessage: nil)))
            default:
                break
            }
            return
        }
        switch command.type {
        case .connectConnector:
            if holdConnectUntilCancelled { pendingConnectID = command.id }
            if connectorId == .google {
                announceAuthURL("https://accounts.google.com/o/oauth2/v2/auth?client_id=x", for: connectorId, requestId: command.id)
            }
            if holdConnectUntilCancelled { return }
            // The browser takes a while in real life; give the view model's event loop time to open it.
            try? await Task.sleep(nanoseconds: 50_000_000)
            switch connectResult {
            case .success(let status):
                if let index = statuses.firstIndex(where: { $0.id == status.id }) { statuses[index] = status }
                yield(.connectorOperationCompleted(PickyConnectorOperationCompletedEvent(requestId: command.id, operation: .connect, connectorId: connectorId, ok: true, errorCode: nil, errorMessage: nil, connector: status)))
            case .failure(let code, let message):
                yield(.connectorOperationCompleted(PickyConnectorOperationCompletedEvent(requestId: command.id, operation: .connect, connectorId: connectorId, ok: false, errorCode: code, errorMessage: message, connector: nil)))
            }
        case .updateConnectorSettings:
            if let message = settingsError {
                yield(.connectorList(PickyConnectorListEvent(commandId: command.id, ok: false, connectors: [], errorMessage: message)))
            } else {
                if let index = statuses.firstIndex(where: { $0.id == .gmail }) { statuses[index].confirmGmail = command.confirmGmail }
                yield(.connectorList(PickyConnectorListEvent(commandId: command.id, ok: true, connectors: statuses, errorMessage: nil)))
            }
        case .cancelConnectorSignIn:
            guard let requestId = pendingConnectID else { return }
            pendingConnectID = nil
            yield(.connectorOperationCompleted(PickyConnectorOperationCompletedEvent(requestId: requestId, operation: .connect, connectorId: connectorId, ok: false, errorCode: "cancelled", errorMessage: "cancelled", connector: nil)))
        case .disconnectConnector:
            yield(.connectorOperationCompleted(PickyConnectorOperationCompletedEvent(
                requestId: command.id, operation: .disconnect, connectorId: connectorId,
                ok: disconnectError == nil, errorCode: disconnectError == nil ? nil : "failed", errorMessage: disconnectError, connector: nil
            )))
        default:
            break
        }
    }

    func announceChange() {
        yield(.connectorsChanged(connectorId: nil))
    }

    func announceAuthURL(_ url: String, for id: PickyConnectorID, requestId: String = "request") {
        yield(.connectorAuthUrlRequested(PickyConnectorAuthUrlRequestedEvent(requestId: requestId, connectorId: id, url: url)))
    }

    private func yield(_ event: PickyEvent) {
        let envelope = PickyEventEnvelope(id: UUID().uuidString, protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: event)
        for continuation in continuations { continuation.yield(.protocolEvent(envelope)) }
    }

    private static func notionServer(transport: String) -> PickyMcpServer {
        let json = """
        {"name":"notion","pickyScope":"all","enabled":true,"exposure":"codemode","transport":"\(transport)","state":"connected","tools":["notion-search"],"usesOAuth":true}
        """
        return try! JSONDecoder().decode(PickyMcpServer.self, from: Data(json.utf8))
    }
}
