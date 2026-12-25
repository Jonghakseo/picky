//
//  PickyHubMcpServersTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubMcpServersTests {
    // MARK: - Pasting server configurations

    @Test func bareEntryUsesTheTypedName() throws {
        let drafts = try PickyMcpServerDraft.parse(name: " docs ", json: #"{"url":"https://example.com/mcp"}"#).get()

        #expect(drafts == [PickyMcpServerDraft(name: "docs", configJson: #"{"url":"https://example.com/mcp"}"#)])
    }

    @Test func bareEntryWithoutNameIsRejected() {
        #expect(PickyMcpServerDraft.parse(name: "", json: #"{"command":"npx"}"#) == .failure(.missingName))
    }

    @Test func pastedClientBlocksKeepTheirServerNames() throws {
        let claudeDesktop = #"""
        {"mcpServers": {
          "filesystem": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]},
          "sentry": {"url": "https://mcp.sentry.dev/mcp"}
        }}
        """#
        let vsCode = #"{"servers": {"github": {"url": "https://api.githubcopilot.com/mcp/"}}}"#

        #expect(try PickyMcpServerDraft.parse(name: "", json: claudeDesktop).get().map(\.name) == ["filesystem", "sentry"])
        #expect(try PickyMcpServerDraft.parse(name: "", json: vsCode).get().map(\.name) == ["github"])
        #expect(try PickyMcpServerDraft.parse(name: "", json: #"{"linear": {"url": "https://mcp.linear.app/mcp"}}"#).get().map(\.name) == ["linear"])
    }

    @Test func typedNameRenamesASinglePastedEntry() throws {
        let drafts = try PickyMcpServerDraft.parse(name: "errors", json: #"{"mcpServers":{"sentry":{"url":"https://mcp.sentry.dev/mcp"}}}"#).get()

        #expect(drafts.map(\.name) == ["errors"])
    }

    @Test func rejectsTextThatIsNotAServerConfiguration() {
        #expect(PickyMcpServerDraft.parse(name: "x", json: "  ") == .failure(.empty))
        #expect(PickyMcpServerDraft.parse(name: "x", json: "{") == .failure(.invalidJSON))
        #expect(PickyMcpServerDraft.parse(name: "x", json: #"{"theme": "dark"}"#) == .failure(.noServerConfig))
    }

    // MARK: - Managing servers through agentd

    @Test func changingScopeUpdatesTheServer() async {
        let client = McpServerFakeClient(servers: [Self.server(name: "sentry", scope: .all)])
        let model = PickyHubMcpServersViewModel(client: client)
        await model.refresh()

        await model.setScope(.main, for: model.servers[0])

        let update = client.sent.last
        #expect(update?.type == .updateMcpServer)
        #expect(update?.name == "sentry")
        #expect(update?.pickyScope == .main)
        #expect(update?.enabled == nil)
        #expect(model.servers.map(\.pickyScope) == [.main])
        #expect(model.feedback == nil)
    }

    @Test func serverAddedOutsideTheHubAppearsWithoutARefresh() async throws {
        let client = McpServerFakeClient(servers: [Self.server(name: "sentry", scope: .all)])
        let model = PickyHubMcpServersViewModel(client: client)
        await model.refresh()

        // `picky mcp-add`, an editor, or `pi mcp add` changed mcp.json; the daemon announces it.
        client.servers.append(Self.server(name: "context7", scope: .all))
        client.announceConfigChange()

        try await waitUntil { model.servers.map(\.name) == ["sentry", "context7"] }
    }

    @Test func serverAddedWhileTheFirstListIsReadAppearsWithoutARefresh() async throws {
        let client = McpServerFakeClient(servers: [Self.server(name: "sentry", scope: .all)])
        let model = PickyHubMcpServersViewModel(client: client)
        client.holdsLists = true
        let firstLoad = Task { await model.refresh() }
        try await waitUntil { client.sent.count == 1 }

        // The list on its way was read before this change.
        client.servers.append(Self.server(name: "context7", scope: .all))
        client.announceConfigChange()
        // Let the page hear of the change before the first answer comes.
        try await Task.sleep(nanoseconds: 100_000_000)
        client.releaseLists()
        await firstLoad.value

        try await waitUntil { model.hasLoaded && model.servers.map(\.name) == ["sentry", "context7"] }
    }

    @Test func configChangeBeforeTheFirstLoadLeavesLoadingToThePage() async throws {
        let client = McpServerFakeClient(servers: [])
        let model = PickyHubMcpServersViewModel(client: client)

        client.announceConfigChange()
        try await Task.sleep(nanoseconds: 100_000_000)

        #expect(client.sent.isEmpty)
        #expect(model.hasLoaded == false)
    }

    @Test func rejectedAddKeepsTheDialogError() async {
        let client = McpServerFakeClient(servers: [])
        client.rejectAdd = ("duplicate", "MCP server \"sentry\" already exists")
        let model = PickyHubMcpServersViewModel(client: client)

        let error = await model.add([PickyMcpServerDraft(name: "sentry", configJson: #"{"url":"https://mcp.sentry.dev/mcp"}"#)], scope: .main)

        #expect(error == L10n.t("hub.mcp.add.error.duplicate", "sentry"))
        #expect(client.sent.map(\.type) == [.addMcpServer])
        #expect(client.sent.first?.pickyScope == .main)
    }

    // MARK: - Editing one entry

    @Test func editFormKeepsStoredSecretsAndKeysItDoesNotShow() throws {
        let listed = #"{"command":"docker","args":["run","-i","ghcr.io/github/github-mcp-server"],"env":{"GITHUB_TOKEN":"••••••••","GITHUB_TOOLSETS":"repos"},"exposure":"direct"}"#
        var draft = try #require(PickyMcpServerEditorDraft(configJson: listed))
        #expect(draft.transport == .stdio)
        #expect(draft.env.first { $0.key == "GITHUB_TOKEN" }?.keepsStoredSecret == true)

        draft.argsText = "run\n-i\n\n--rm\nghcr.io/github/github-mcp-server\n"
        if let index = draft.env.firstIndex(where: { $0.key == "GITHUB_TOOLSETS" }) { draft.env[index].value = "repos,issues" }

        let saved = try #require(try JSONSerialization.jsonObject(with: Data(draft.configJson.utf8)) as? [String: Any])
        #expect(saved["args"] as? [String] == ["run", "-i", "--rm", "ghcr.io/github/github-mcp-server"])
        // The untouched secret goes back masked, so agentd keeps the stored value.
        #expect(saved["env"] as? [String: String] == ["GITHUB_TOKEN": pickyMcpSecretMask, "GITHUB_TOOLSETS": "repos,issues"])
        #expect(saved["exposure"] as? String == "direct")
    }

    @Test func savingTheEditFormReplacesTheEntryWithTheChosenScope() async {
        let client = McpServerFakeClient(servers: [Self.server(name: "sentry", scope: .all)])
        let model = PickyHubMcpServersViewModel(client: client)
        await model.refresh()

        let failure = await model.saveConfig(#"{"url":"https://mcp.sentry.dev/mcp/orbitlab"}"#, scope: .main, for: model.servers[0])

        #expect(failure == nil)
        let update = client.sent.last
        #expect(update?.type == .updateMcpServer)
        #expect(update?.configJson == #"{"url":"https://mcp.sentry.dev/mcp/orbitlab"}"#)
        #expect(update?.pickyScope == .main)
    }

    // MARK: - Asking the main agent

    @Test func askedProposalArrivesAndAppliesWithTheTypedSecret() async throws {
        let client = McpServerFakeClient(servers: [])
        var messages: [String] = []
        let model = PickyHubMcpServersViewModel(client: client) { messages.append($0) }
        await model.refresh()

        let since = Date()
        #expect(await model.ask(.add("Sentry 연결해 줘")) == nil)
        #expect(messages.count == 1 && messages[0].contains("Sentry 연결해 줘"))
        #expect(model.waitingSince != nil)

        // The agent's manage_mcp_servers tool proposed it; the primary daemon broadcasts every open proposal.
        let proposal = Self.proposal(name: "github", secrets: ["env.GITHUB_TOKEN"], createdAt: Date())
        client.announceProposals([proposal])
        try await waitUntil { model.proposal(after: since) == proposal }
        #expect(model.waitingSince == nil)

        let outcome = await model.apply(proposal, secrets: ["env.GITHUB_TOKEN": "ghp_typed"], scope: .main)

        #expect(outcome == .connected(name: "github", toolCount: 26))
        let apply = try #require(client.sent.last)
        #expect(apply.type == .applyMcpServerProposal)
        #expect(apply.proposalId == proposal.id)
        #expect(apply.secrets == ["env.GITHUB_TOKEN": "ghp_typed"])
        #expect(apply.pickyScope == .main)
    }

    @Test func serverThatNeedsSignInIsSignedInRightAfterApplying() async {
        let client = McpServerFakeClient(servers: [])
        client.appliedState = "needs-auth"
        let model = PickyHubMcpServersViewModel(client: client) { _ in }
        let proposal = Self.proposal(name: "sentry", secrets: [], createdAt: Date())

        let outcome = await model.apply(proposal, secrets: [:], scope: .all)

        #expect(client.sent.map(\.type).prefix(2) == [.applyMcpServerProposal, .signInMcpServer])
        #expect(client.sent[1].name == "sentry")
        if case .connected(let name, _) = outcome { #expect(name == "sentry") } else { Issue.record("Expected connected, got \(outcome)") }
    }

    @Test func proposalShowsWhatChangesAgainstWhatItReplaces() {
        let proposal = Self.proposal(
            name: "github", secrets: [], createdAt: Date(),
            config: #"{"url":"https://api.githubcopilot.com/mcp/"}"#,
            previous: #"{"command":"npx","args":["-y","@modelcontextprotocol/server-github"]}"#
        )
        let presentation = PickyMcpServerProposalPresentation(proposal: proposal)

        #expect(presentation.isRemote)
        #expect(presentation.usesBrowserSignIn)
        #expect(presentation.changes.map(\.field) == ["args", "command", "url"])
        #expect(presentation.changes.first { $0.field == "url" }?.before == nil)
    }

    @Test func waitingRowTurnsLateAfterThreeMinutes() {
        let sent = Date(timeIntervalSince1970: 1_000)

        #expect(PickyHubMcpServersViewModel.WaitingStatus(since: sent, now: sent.addingTimeInterval(5)) == .drafting)
        #expect(PickyHubMcpServersViewModel.WaitingStatus(since: sent, now: sent.addingTimeInterval(179)) == .drafting)
        #expect(PickyHubMcpServersViewModel.WaitingStatus(since: sent, now: sent.addingTimeInterval(180)) == .late)
    }

    @Test func stoppingTheWaitHidesTheRowButALaterProposalStillArrives() async throws {
        let client = McpServerFakeClient(servers: [])
        let model = PickyHubMcpServersViewModel(client: client) { _ in }
        await model.refresh()
        #expect(await model.ask(.add("Sentry 연결해 줘")) == nil)
        #expect(model.waitingSince != nil)

        model.stopWaiting()
        #expect(model.waitingSince == nil)

        client.announceProposals([Self.proposal(name: "sentry", secrets: [], createdAt: Date())])
        try await waitUntil { model.proposals.map(\.name) == ["sentry"] }
        #expect(model.waitingSince == nil)
    }

    @Test func signingInAgainFromTheEndScreenReportsWhetherTheServerIsUsable() async {
        let client = McpServerFakeClient(servers: [Self.server(name: "linear", scope: .all)])
        let model = PickyHubMcpServersViewModel(client: client) { _ in }

        let success = await model.signInAgain(name: "linear")
        #expect(success == .connected(name: "linear", toolCount: 1))
        #expect(client.sent.map(\.type).first == .signInMcpServer)
        #expect(client.sent.first?.name == "linear")

        client.rejectSignIn = "Browser sign-in did not finish"
        let failure = await model.signInAgain(name: "linear")
        #expect(failure == .needsSignIn(name: "linear", message: "Browser sign-in did not finish"))
    }

    @Test func cancellingASignInEndsItWithoutAnError() async throws {
        let client = McpServerFakeClient(servers: [Self.server(name: "linear", scope: .all)])
        client.holdSignIn = true
        let model = PickyHubMcpServersViewModel(client: client) { _ in }
        await model.refresh()

        let fromRow = Task { await model.signIn(model.servers[0]) }
        try await waitUntil { model.signingInName == "linear" }
        await model.cancelSignIn(name: "linear")
        await fromRow.value
        #expect(client.sent.contains { $0.type == .cancelMcpServerSignIn && $0.name == "linear" })
        #expect(model.signingInName == nil)
        #expect(!model.busyNames.contains("linear"))
        #expect(model.feedback == nil)

        let fromDialog = Task { await model.signInAgain(name: "linear") }
        try await waitUntil { model.signingInName == "linear" }
        await model.cancelSignIn(name: "linear")
        #expect(await fromDialog.value == .needsSignIn(name: "linear", message: nil))
    }

    @Test func openingAProposalByHandKeepsTheTypedSecretsAndNeverSavesTheMask() throws {
        func secrets(_ object: [String: Any], _ section: String) -> [String: String]? { object[section] as? [String: String] }
        func object(_ json: String) throws -> [String: Any] { try #require(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]) }
        let config = #"{"url":"https://mcp.example.com/mcp","headers":{"Authorization":"••••••••","X-Team":"••••••••"}}"#
        var add = Self.proposal(name: "example", secrets: ["headers.Authorization", "headers.X-Team"], createdAt: Date(), config: config)
        add = try Self.withTemplates(add, ["headers.Authorization": "Bearer {secret}"])

        let typed = try object(PickyMcpServerProposalPresentation.manualJSON(for: add, typedSecrets: ["headers.Authorization": " abc123 "]))

        // The typed token goes into the agent's template; the one nobody typed is blank, not the mask.
        #expect(secrets(typed, "headers") == ["Authorization": "Bearer abc123", "X-Team": ""])

        // An update keeps the mask, which agentd reads as "keep the stored value".
        let update = Self.proposal(name: "example", secrets: ["headers.X-Team"], createdAt: Date(), config: config, previous: config)
        let kept = try object(PickyMcpServerProposalPresentation.manualJSON(for: update, typedSecrets: [:]))
        #expect(secrets(kept, "headers")?["X-Team"] == pickyMcpSecretMask)
    }

    // MARK: - Feedback under the list

    @Test func aSuccessLineGoesAwayByItselfAfterAFewSeconds() async throws {
        let client = McpServerFakeClient(servers: [Self.server(name: "linear", scope: .all, state: "needs-auth")])
        let model = PickyHubMcpServersViewModel(client: client)
        await model.refresh()
        let (release, expire) = AsyncStream<Void>.makeStream()
        var waited: [Duration] = []
        model.waitForFeedbackExpiry = { lifetime in
            waited.append(lifetime)
            for await _ in release { break }
        }

        await model.signIn(model.servers[0])
        #expect(model.feedback == .init(message: L10n.t("hub.mcp.feedback.signedIn", "linear"), isError: false))
        #expect(waited == [PickyHubMcpServersViewModel.successFeedbackLifetime])

        expire.yield()
        try await waitUntil { model.feedback == nil }
    }

    @Test func anErrorStaysUntilTheNextAction() async throws {
        let client = McpServerFakeClient(servers: [Self.server(name: "linear", scope: .all, state: "needs-auth")])
        client.rejectSignIn = "Browser sign-in did not finish"
        let model = PickyHubMcpServersViewModel(client: client)
        await model.refresh()
        let (release, _) = AsyncStream<Void>.makeStream()
        var waited = 0
        model.waitForFeedbackExpiry = { _ in
            waited += 1
            for await _ in release { break }
        }

        await model.signIn(model.servers[0])
        try await Task.sleep(nanoseconds: 100_000_000)

        #expect(model.feedback?.isError == true)
        #expect(waited == 0)

        // The next action clears it.
        client.rejectSignIn = nil
        await model.signOut(model.servers[0])
        #expect(model.feedback?.isError == false)
    }

    // MARK: - Plain-language errors

    @Test func connectionErrorNamesTheMissingCommand() {
        let npx = PickyMcpErrorPresentation.connection("Connection closed: spawn npx ENOENT. PATH에 npx가 없어요.")
        let docker = PickyMcpErrorPresentation.connection("spawn /opt/homebrew/bin/docker ENOENT")

        #expect(npx.summary == L10n.t("hub.mcp.error.npxMissing"))
        #expect(npx.details == "Connection closed: spawn npx ENOENT. PATH에 npx가 없어요.")
        #expect(docker.summary == L10n.t("hub.mcp.error.commandMissing", "docker"))
    }

    @Test func connectionErrorRecognizesARejectedSignIn() {
        #expect(PickyMcpErrorPresentation.connection("Error POSTing to endpoint (HTTP 401): invalid_token").summary == L10n.t("hub.mcp.error.unauthorized"))
        #expect(PickyMcpErrorPresentation.connection("Unauthorized").summary == L10n.t("hub.mcp.error.unauthorized"))
        // A number that merely contains 401 is not a status code.
        #expect(PickyMcpErrorPresentation.connection("connect ECONNREFUSED 127.0.0.1:4010").summary == L10n.t("hub.mcp.error.generic"))
    }

    @Test func otherConnectionErrorsGetOneGenericLineAndKeepTheOriginalText() {
        let error = PickyMcpErrorPresentation.connection("MCP error -32000: Connection closed")

        #expect(error.summary == L10n.t("hub.mcp.error.generic"))
        #expect(error.details == "MCP error -32000: Connection closed")
    }

    @Test func configFileErrorNamesThePositionOnlyWhenTheParserDid() {
        let node18 = "/Users/me/.pi/agent/mcp.json: Unexpected token } in JSON at position 412"
        let node20 = "/Users/me/.pi/agent/mcp.json: Expected ',' or '}' after property value in JSON at position 31 (line 3 column 5)"
        let node22 = #"/Users/me/.pi/agent/mcp.json: Unexpected token '}', "{"mcpServ"... is not valid JSON"#
        let shape = "/Users/me/.pi/agent/mcp.json: mcpServers must be an object"

        #expect(PickyMcpErrorPresentation.configFile(node18).summary == L10n.t("hub.mcp.configError.position", Int64(412)))
        #expect(PickyMcpErrorPresentation.configFile(node20).summary == L10n.t("hub.mcp.configError.position", Int64(31)))
        #expect(PickyMcpErrorPresentation.configFile(node22).summary == L10n.t("hub.mcp.configError.generic"))
        #expect(PickyMcpErrorPresentation.configFile(shape).summary == L10n.t("hub.mcp.configError.generic"))
        #expect(PickyMcpErrorPresentation.configFile(node18).details == node18)
    }

    // MARK: - Server rows

    @Test func rowSummarizesHowTheServerRuns() {
        let docker = Self.listedServer(config: #"{"command":"docker","args":["run","-i","--rm","ghcr.io/github/github-mcp-server:latest"]}"#)
        let npx = Self.listedServer(config: #"{"command":"npx","args":["-y","@upstash/context7-mcp@latest"]}"#)
        let bare = Self.listedServer(config: #"{"command":"my-server"}"#)
        let remote = Self.listedServer(config: #"{"url":"https://mcp.sentry.dev/mcp"}"#)

        #expect(PickyMcpServerRowPresentation(server: docker, canEdit: true).runSummary == "docker · github-mcp-server")
        #expect(PickyMcpServerRowPresentation(server: npx, canEdit: true).runSummary == "npx · context7-mcp")
        #expect(PickyMcpServerRowPresentation(server: bare, canEdit: true).runSummary == "my-server")
        #expect(PickyMcpServerRowPresentation(server: remote, canEdit: true).runSummary == "mcp.sentry.dev")
    }

    @Test func rowSummaryStillWorksWhenTheDaemonDoesNotListTheEntrySettings() {
        let remote = Self.listedServer(transport: "https://mcp.linear.app/mcp")
        let local = Self.listedServer(transport: "npx -y @upstash/context7-mcp")

        #expect(PickyMcpServerRowPresentation(server: remote, canEdit: false).runSummary == "mcp.linear.app")
        #expect(PickyMcpServerRowPresentation(server: local, canEdit: false).runSummary == "npx · context7-mcp")
    }

    @Test func rowNamesTheScopeOnlyWhenItIsNotTheDefault() {
        #expect(PickyMcpServerRowPresentation(server: Self.listedServer(scope: .all), canEdit: true).scopeLabel == nil)
        #expect(PickyMcpServerRowPresentation(server: Self.listedServer(scope: .main), canEdit: true).scopeLabel == PickyMcpScope.main.title)
    }

    @Test func onlyAServerWaitingForSignInHasALoginButton() {
        func presentation(state: String, oauth: Bool = true) -> PickyMcpServerRowPresentation {
            PickyMcpServerRowPresentation(server: Self.listedServer(state: state, usesOAuth: oauth), canEdit: true)
        }

        #expect(presentation(state: "needs-auth").showsSignInButton)
        #expect(!presentation(state: "needs-auth", oauth: false).showsSignInButton)
        #expect(!presentation(state: "connected").showsSignInButton)
        #expect(!presentation(state: "failed").showsSignInButton)
    }

    @Test func aTurnedOffServerIsDimmedWithoutAStateBadge() {
        let off = PickyMcpServerRowPresentation(server: Self.listedServer(state: "disabled", enabled: false), canEdit: true)
        let on = PickyMcpServerRowPresentation(server: Self.listedServer(state: "connected"), canEdit: true)

        #expect(off.isDimmed && !off.showsStateBadge)
        #expect(!on.isDimmed && on.showsStateBadge)
    }

    @Test func rowMenuOffersWhatTheServerCanDo() {
        let signedIn = Self.listedServer(state: "connected", usesOAuth: true)
        let local = Self.listedServer(state: "connected", usesOAuth: false)
        let noTools = Self.listedServer(state: "failed", usesOAuth: false, tools: [])

        #expect(PickyMcpServerRowPresentation(server: signedIn, canEdit: true).menuItems == [.viewTools, .scope, .signOut, .edit, .remove])
        #expect(PickyMcpServerRowPresentation(server: local, canEdit: true).menuItems == [.viewTools, .scope, .edit, .remove])
        #expect(PickyMcpServerRowPresentation(server: noTools, canEdit: false).menuItems == [.scope, .remove])
    }

    @Test func proposalCardsAreBadgedByWhatTheyDo() {
        let add = Self.proposal(name: "sentry", secrets: [], createdAt: Date())
        let update = Self.proposal(name: "github", secrets: [], createdAt: Date(), previous: #"{"command":"npx"}"#)
        let failed = Self.proposal(name: "linear", secrets: [], createdAt: Date(), error: "spawn npx ENOENT")

        #expect(PickyMcpServerProposalPresentation(proposal: add).badge == .add)
        #expect(PickyMcpServerProposalPresentation(proposal: update).badge == .update)
        #expect(PickyMcpServerProposalPresentation(proposal: failed).badge == .failed)
    }

    @Test func updateReviewListsWhatChangesWithoutShowingSecrets() {
        let proposal = Self.proposal(
            name: "context7", secrets: ["headers.CONTEXT7_API_KEY"], createdAt: Date(),
            config: #"{"url":"https://mcp.context7.com/mcp","headers":{"CONTEXT7_API_KEY":"••••••••"}}"#,
            previous: #"{"command":"npx","args":["-y","@upstash/context7-mcp"]}"#
        )
        let lines = PickyMcpServerProposalPresentation(proposal: proposal).changeLines

        #expect(lines == [
            L10n.t("hub.mcp.review.change.transport", L10n.t("hub.mcp.edit.meta.stdio"), L10n.t("hub.mcp.edit.meta.http")),
            L10n.t("hub.mcp.review.change.addedValue", L10n.t("hub.mcp.review.url"), "https://mcp.context7.com/mcp"),
            L10n.t("hub.mcp.review.change.removedValue", L10n.t("hub.mcp.edit.command"), "npx -y @upstash/context7-mcp"),
            L10n.t("hub.mcp.review.change.added", L10n.t("hub.mcp.review.change.header", "CONTEXT7_API_KEY")),
        ])
        #expect(!lines.joined().contains("••••"))
    }

    @Test func updateReviewShowsOldAndNewForAChangedValue() {
        let proposal = Self.proposal(
            name: "github", secrets: [], createdAt: Date(),
            config: #"{"command":"docker","args":["run","image:2"],"env":{"GITHUB_TOOLSETS":"repos,issues"}}"#,
            previous: #"{"command":"docker","args":["run","image:1"],"env":{"GITHUB_TOOLSETS":"repos"}}"#
        )

        #expect(PickyMcpServerProposalPresentation(proposal: proposal).changeLines == [
            L10n.t("hub.mcp.review.change.changed", L10n.t("hub.mcp.edit.command"), "docker run image:1", "docker run image:2"),
            L10n.t("hub.mcp.review.change.changed", L10n.t("hub.mcp.review.change.env", "GITHUB_TOOLSETS"), "repos", "repos,issues"),
        ])
    }

    @Test func additionHasNoChangeListEvenWhenItReplacesAnEarlierProposal() {
        var object: [String: Any] = [
            "id": "p", "name": "sentry", "kind": "add", "configJson": #"{"url":"https://mcp.sentry.dev/mcp"}"#,
            "previousConfigJson": #"{"url":"https://old.example.com/mcp"}"#,
            "secrets": [], "summary": "", "createdAt": "2026-11-06T00:00:00Z",
        ]
        object["error"] = NSNull()
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let proposal = try! decoder.decode(PickyMcpServerProposal.self, from: JSONSerialization.data(withJSONObject: object))
        let presentation = PickyMcpServerProposalPresentation(proposal: proposal)

        #expect(presentation.changeLines.isEmpty)
        #expect(!presentation.changes.isEmpty)
    }

    @Test func decodesPiConnectionStatesIncludingFutureOnes() {
        #expect(Self.server(name: "a", scope: .all, state: "needs-auth").state == .needsAuth)
        #expect(Self.server(name: "a", scope: .all, state: "rate-limited").state == .failed)
    }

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

    private static func proposal(name: String, secrets: [String], createdAt: Date, config: String = #"{"command":"docker"}"#, previous: String? = nil, error: String? = nil) -> PickyMcpServerProposal {
        var object: [String: Any] = [
            "id": "proposal-\(name)", "name": name, "kind": previous == nil ? "add" : "update", "configJson": config,
            "secrets": secrets.map { ["path": $0] }, "summary": "Connect \(name)",
            "createdAt": ISO8601DateFormatter().string(from: createdAt.addingTimeInterval(1)),
        ]
        if let previous { object["previousConfigJson"] = previous }
        if let error { object["error"] = error }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try! decoder.decode(PickyMcpServerProposal.self, from: JSONSerialization.data(withJSONObject: object))
    }

    /// The same proposal with a template on some secrets, as the agent's tool may send.
    private static func withTemplates(_ proposal: PickyMcpServerProposal, _ templates: [String: String]) throws -> PickyMcpServerProposal {
        let object: [String: Any] = [
            "id": proposal.id, "name": proposal.name, "kind": proposal.kind.rawValue, "configJson": proposal.configJson,
            "secrets": proposal.secrets.map { secret -> [String: Any] in
                var entry: [String: Any] = ["path": secret.path]
                if let template = templates[secret.path] { entry["template"] = template }
                return entry
            },
            "summary": proposal.summary, "createdAt": "2026-11-06T00:00:00Z",
        ]
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(PickyMcpServerProposal.self, from: JSONSerialization.data(withJSONObject: object))
    }

    /// A server as agentd lists it, with only the fields a test cares about changed.
    private static func listedServer(
        config: String? = nil,
        transport: String = "https://example.com/mcp",
        scope: PickyMcpScope = .all,
        state: String = "connected",
        enabled: Bool = true,
        usesOAuth: Bool = false,
        tools: [String] = ["search"]
    ) -> PickyMcpServer {
        var object: [String: Any] = [
            "name": "server", "pickyScope": scope.rawValue, "enabled": enabled, "exposure": "codemode",
            "transport": transport, "state": state, "tools": tools, "usesOAuth": usesOAuth,
        ]
        if let config { object["configJson"] = config }
        return try! JSONDecoder().decode(PickyMcpServer.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private static func server(name: String, scope: PickyMcpScope, state: String = "connected") -> PickyMcpServer {
        let json = """
        {"name":"\(name)","pickyScope":"\(scope.rawValue)","enabled":true,"exposure":"codemode","transport":"https://example.com/mcp","state":"\(state)","tools":["search"],"usesOAuth":true}
        """
        return try! JSONDecoder().decode(PickyMcpServer.self, from: Data(json.utf8))
    }
}

/// Answers MCP commands the way agentd does, on every open event stream.
@MainActor
private final class McpServerFakeClient: PickyAgentClient {
    private(set) var sent: [PickyCommandEnvelope] = []
    var rejectAdd: (code: String, message: String)?
    var rejectSignIn: String?
    /// A sign-in waits for the browser, as agentd's does, until it is cancelled.
    var holdSignIn = false
    private var heldSignIn: PickyCommandEnvelope?
    var appliedState = "connected"
    /// Lists are read when asked for, and answered only on `releaseLists()`.
    var holdsLists = false
    private var heldLists: [PickyEvent] = []
    var servers: [PickyMcpServer]
    private var continuations: [AsyncStream<PickyClientEvent>.Continuation] = []

    init(servers: [PickyMcpServer]) {
        self.servers = servers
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
        let event: PickyEvent
        switch command.type {
        case .listMcpServers:
            event = .mcpServerList(PickyMcpServerListEvent(commandId: command.id, ok: true, configPath: "/tmp/mcp.json", servers: servers, configErrors: [], errorMessage: nil))
            if holdsLists {
                heldLists.append(event)
                return
            }
        case .applyMcpServerProposal:
            event = .mcpServerOperationCompleted(PickyMcpServerOperationCompletedEvent(
                requestId: command.id, operation: .applyProposal, name: command.proposalId?.replacingOccurrences(of: "proposal-", with: "") ?? "",
                ok: true, errorCode: nil, errorMessage: nil, state: PickyMcpServer.State(rawValue: appliedState), toolCount: 26
            ))
        case .signInMcpServer where holdSignIn:
            heldSignIn = command
            return
        case .cancelMcpServerSignIn:
            guard let held = heldSignIn else {
                event = .mcpServerOperationCompleted(PickyMcpServerOperationCompletedEvent(requestId: command.id, operation: .cancelSignIn, name: command.name ?? "", ok: false, errorCode: "notFound", errorMessage: "No sign-in"))
                break
            }
            heldSignIn = nil
            yield(.mcpServerOperationCompleted(PickyMcpServerOperationCompletedEvent(requestId: held.id, operation: .signIn, name: held.name ?? "", ok: false, errorCode: "cancelled", errorMessage: "Sign-in was cancelled.")))
            event = .mcpServerOperationCompleted(PickyMcpServerOperationCompletedEvent(requestId: command.id, operation: .cancelSignIn, name: command.name ?? "", ok: true, errorCode: nil, errorMessage: nil))
        case .signInMcpServer where rejectSignIn != nil:
            event = .mcpServerOperationCompleted(PickyMcpServerOperationCompletedEvent(requestId: command.id, operation: .signIn, name: command.name ?? "", ok: false, errorCode: nil, errorMessage: rejectSignIn))
        case .addMcpServer where rejectAdd != nil:
            event = .mcpServerOperationCompleted(PickyMcpServerOperationCompletedEvent(requestId: command.id, operation: .add, name: command.name ?? "", ok: false, errorCode: rejectAdd?.code, errorMessage: rejectAdd?.message))
        default:
            event = .mcpServerOperationCompleted(PickyMcpServerOperationCompletedEvent(requestId: command.id, operation: .update, name: command.name ?? "", ok: true, errorCode: nil, errorMessage: nil))
        }
        yield(event)
    }

    func releaseLists() {
        holdsLists = false
        for list in heldLists { yield(list) }
        heldLists = []
    }

    func announceProposals(_ proposals: [PickyMcpServerProposal]) {
        yield(.mcpServerProposalsChanged(proposals))
    }

    func announceConfigChange() {
        yield(.mcpServersChanged)
    }

    private func yield(_ event: PickyEvent) {
        let envelope = PickyEventEnvelope(id: UUID().uuidString, protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: event)
        for continuation in continuations { continuation.yield(.protocolEvent(envelope)) }
    }
}
