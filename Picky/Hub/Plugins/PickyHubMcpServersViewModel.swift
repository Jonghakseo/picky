//
//  PickyHubMcpServersViewModel.swift
//  Picky
//
//  State for the MCP servers section of the Hub Plugins page. The primary
//  daemon announces every change to Pi's mcp.json (`mcpServersChanged`),
//  whether it came from this page, `picky mcp-add`, or an edit outside Picky.
//  The list refreshes on that announcement, and the plugin reload controller
//  applies the same announcement to running sessions, so this page neither
//  reloads sessions itself nor refreshes after its own edits. Sign-in does not
//  touch mcp.json and refreshes here directly.
//

import Combine
import Foundation

@MainActor
final class PickyHubMcpServersViewModel: ObservableObject {
    struct Feedback: Equatable {
        let message: String
        let isError: Bool
    }

    @Published private(set) var servers: [PickyMcpServer] = []
    @Published private(set) var configErrors: [String] = []
    @Published private(set) var configPath: String?
    @Published private(set) var isLoading = false
    @Published private(set) var hasLoaded = false
    @Published private(set) var loadError: String?
    /// Servers with a change or sign-in in flight.
    @Published private(set) var busyNames: Set<String> = []
    @Published private(set) var signingInName: String?
    /// The result of the last action. A success line goes away by itself; an error stays until the next action.
    @Published private(set) var feedback: Feedback?
    /// Server changes the main agent proposed, waiting for the user. The primary daemon owns them.
    @Published private(set) var proposals: [PickyMcpServerProposal] = []
    /// When the last request went to the main agent, until a proposal newer than it arrives.
    @Published private(set) var waitingSince: Date?

    /// What the waiting row says. The agent usually answers within a minute or two; after three
    /// minutes the row sends the user to the conversation instead of spinning on.
    enum WaitingStatus: Equatable {
        case drafting
        case late

        static let lateAfter: TimeInterval = 180

        init(since: Date, now: Date) {
            self = now.timeIntervalSince(since) >= Self.lateAfter ? .late : .drafting
        }
    }

    /// How the Hub asks the main agent. One request becomes one ordinary message in the main conversation.
    enum AgentRequest: Equatable {
        case add(String)
        case edit(server: String, request: String)
        /// The proposal for `server` did not connect; asked once per dialog, on the user's behalf.
        case fix(server: String, error: String)

        var message: String {
            switch self {
            case .add(let request): L10n.t("hub.mcp.ask.message.add", request)
            case .edit(let server, let request): L10n.t("hub.mcp.ask.message.edit", server, request)
            case .fix(let server, let error): L10n.t("hub.mcp.ask.message.fix", server, error)
            }
        }
    }

    enum AskError: LocalizedError {
        case unavailable
        case rejected(String?)

        var errorDescription: String? {
            switch self {
            case .unavailable: L10n.t("hub.mcp.ask.error.unavailable")
            case .rejected(let message): message ?? L10n.t("hub.mcp.ask.error.unavailable")
            }
        }
    }

    /// What applying a proposal ended in, after any browser sign-in it needed.
    enum ApplyOutcome: Equatable {
        case connected(name: String, toolCount: Int)
        /// The server is saved but still needs the browser sign-in that failed or was left unfinished.
        /// `message` is nil when the user cancelled the sign-in.
        case needsSignIn(name: String, message: String?)
        case failed(String)
    }

    /// How long a success line stays under the list. The state badge already shows the result.
    static let successFeedbackLifetime: Duration = .seconds(5)
    /// Waits out a success line's lifetime. Tests replace it to control the clock.
    var waitForFeedbackExpiry: (Duration) async -> Void = { try? await Task.sleep(for: $0) }
    private var feedbackExpiry: Task<Void, Never>?

    private let client: any PickyAgentClient
    private let sendToMainAgent: ((String) async throws -> Void)?
    private var refreshGeneration = 0
    private var eventTask: Task<Void, Never>?

    /// Without `sendToMainAgent` (renders, tests) the Hub offers only the JSON paths.
    init(client: any PickyAgentClient, sendToMainAgent: ((String) async throws -> Void)? = nil) {
        self.client = client
        self.sendToMainAgent = sendToMainAgent
        let stream = client.events
        eventTask = Task { [weak self] in
            for await event in stream {
                guard case .protocolEvent(let envelope) = event else { continue }
                switch envelope.event {
                case .mcpServersChanged: self?.configChanged()
                case .mcpServerProposalsChanged(let proposals): self?.receive(proposals)
                default: continue
                }
            }
        }
    }

    var canAskAgent: Bool { sendToMainAgent != nil }

    deinit {
        eventTask?.cancel()
    }

    /// Before the first load the page's own `.task` loads the list. A change
    /// during that load may have missed it, so the list is read again. A later
    /// refresh supersedes an earlier one, so overlapping changes publish once.
    private func configChanged() {
        guard hasLoaded || isLoading else { return }
        Task { await refresh() }
    }

    func refresh() async {
        refreshGeneration += 1
        let generation = refreshGeneration
        isLoading = true
        loadError = nil
        let result = await PickyMcpServerClient.list(client: client)
        // A later refresh owns the published state.
        guard generation == refreshGeneration else { return }
        isLoading = false
        hasLoaded = true
        switch result {
        case .success(let listing):
            servers = listing.servers
            configErrors = listing.configErrors
            configPath = listing.configPath
            if let proposals = listing.proposals { receive(proposals) }
        case .failure(let failure):
            loadError = Self.message(for: failure)
        }
    }

    /// Adds every draft. Returns the first failure's message, or nil when all were added.
    func add(_ drafts: [PickyMcpServerDraft], scope: PickyMcpScope) async -> String? {
        for draft in drafts {
            if case .failure(let error) = await PickyMcpServerClient.add(name: draft.name, configJson: draft.configJson, scope: scope, client: client) {
                return Self.addMessage(for: error, name: draft.name)
            }
        }
        return nil
    }

    func setScope(_ scope: PickyMcpScope, for server: PickyMcpServer) async {
        guard server.pickyScope != scope else { return }
        await change(server) {
            await PickyMcpServerClient.update(name: server.name, scope: scope, client: self.client)
        } onSuccess: {
            self.replace(server.name) { $0.pickyScope = scope }
        }
    }

    func setEnabled(_ enabled: Bool, for server: PickyMcpServer) async {
        guard server.enabled != enabled else { return }
        await change(server) {
            await PickyMcpServerClient.update(name: server.name, enabled: enabled, client: self.client)
        } onSuccess: {}
    }

    func remove(_ server: PickyMcpServer) async {
        await change(server) {
            await PickyMcpServerClient.remove(name: server.name, client: self.client)
        } onSuccess: {
            self.servers.removeAll { $0.name == server.name }
            self.show(Feedback(message: L10n.t("hub.mcp.feedback.removed", server.name), isError: false))
        }
    }

    func signIn(_ server: PickyMcpServer) async {
        busyNames.insert(server.name)
        signingInName = server.name
        show(nil)
        let result = await PickyMcpServerClient.signIn(name: server.name, client: client)
        signingInName = nil
        busyNames.remove(server.name)
        switch result {
        case .success:
            show(Feedback(message: L10n.t("hub.mcp.feedback.signedIn", server.name), isError: false))
        case .failure(let failure) where failure.isCancelled:
            break
        case .failure(let failure):
            show(Feedback(message: L10n.t("hub.mcp.error.signIn", server.name, Self.message(for: failure)), isError: true))
        }
        await refresh()
    }

    /// Stops the browser sign-in running for `name`. The pending sign-in then ends without an error.
    func cancelSignIn(name: String) async {
        guard signingInName == name else { return }
        // A failure means the sign-in already ended; its own result is what the user sees.
        _ = await PickyMcpServerClient.cancelSignIn(name: name, client: client)
    }

    func signOut(_ server: PickyMcpServer) async {
        busyNames.insert(server.name)
        show(nil)
        let result = await PickyMcpServerClient.signOut(name: server.name, client: client)
        busyNames.remove(server.name)
        switch result {
        case .success:
            show(Feedback(message: L10n.t("hub.mcp.feedback.signedOut", server.name), isError: false))
        case .failure(let failure):
            show(Feedback(message: L10n.t("hub.mcp.error.operation", server.name, Self.message(for: failure)), isError: true))
        }
        await refresh()
    }

    // MARK: - Asking the main agent

    /// Sends the request to the main conversation. Returns the failure to show, or nil once it is sent.
    func ask(_ request: AgentRequest) async -> String? {
        guard let sendToMainAgent else { return L10n.t("hub.mcp.ask.error.unavailable") }
        let sentAt = Date()
        do {
            try await sendToMainAgent(request.message)
            waitingSince = sentAt
            return nil
        } catch {
            return L10n.t("hub.mcp.ask.error.send", error.localizedDescription)
        }
    }

    /// The user stopped waiting. The request stays in the conversation; a proposal that arrives later still shows up.
    func stopWaiting() {
        waitingSince = nil
    }

    /// The newest proposal made after `date`, for `server` when given.
    func proposal(after date: Date, for server: String? = nil) -> PickyMcpServerProposal? {
        proposals
            .filter { $0.createdAt >= date && (server == nil || $0.name == server) }
            .max { $0.createdAt < $1.createdAt }
    }

    func proposal(id: String) -> PickyMcpServerProposal? {
        proposals.first { $0.id == id }
    }

    /// Writes the proposal with the typed secrets, connects, and runs a browser sign-in when the server asks for one.
    func apply(_ proposal: PickyMcpServerProposal, secrets: [String: String], scope: PickyMcpScope) async -> ApplyOutcome {
        busyNames.insert(proposal.name)
        defer { busyNames.remove(proposal.name) }
        switch await PickyMcpServerClient.applyProposal(id: proposal.id, secrets: secrets, scope: scope, client: client) {
        case .failure(let failure):
            return .failed(Self.message(for: failure))
        case .success(let applied) where applied.state == .needsAuth:
            return await finishSignIn(name: applied.name)
        case .success(let applied):
            return .connected(name: applied.name, toolCount: applied.toolCount)
        }
    }

    /// The browser sign-in a saved server still needs, asked again from the review's end screen. Same action as the row's sign-in button.
    func signInAgain(name: String) async -> ApplyOutcome {
        busyNames.insert(name)
        defer { busyNames.remove(name) }
        return await finishSignIn(name: name)
    }

    /// Runs the browser sign-in, refreshes the list, and reports whether the server is usable now.
    private func finishSignIn(name: String) async -> ApplyOutcome {
        signingInName = name
        let signIn = await PickyMcpServerClient.signIn(name: name, client: client)
        signingInName = nil
        await refresh()
        if case .failure(let failure) = signIn {
            return .needsSignIn(name: name, message: failure.isCancelled ? nil : Self.message(for: failure))
        }
        return .connected(name: name, toolCount: servers.first { $0.name == name }?.tools.count ?? 0)
    }

    func dismiss(_ proposal: PickyMcpServerProposal) async {
        if case .failure(let failure) = await PickyMcpServerClient.dismissProposal(id: proposal.id, client: client) {
            show(Feedback(message: L10n.t("hub.mcp.error.operation", proposal.name, Self.message(for: failure)), isError: true))
        }
    }

    /// Saves the edit form. Returns the failure to show, or nil when saved.
    func saveConfig(_ configJson: String, scope: PickyMcpScope, for server: PickyMcpServer) async -> String? {
        busyNames.insert(server.name)
        defer { busyNames.remove(server.name) }
        switch await PickyMcpServerClient.replaceConfig(name: server.name, configJson: configJson, scope: scope, client: client) {
        case .success:
            show(Feedback(message: L10n.t("hub.mcp.feedback.saved", server.name), isError: false))
            return nil
        case .failure(.rejected(_, let detail)):
            return L10n.t("hub.mcp.add.error.invalid", server.name, detail)
        case .failure(let failure):
            return Self.message(for: failure)
        }
    }

    private func receive(_ next: [PickyMcpServerProposal]) {
        proposals = next.sorted { $0.createdAt < $1.createdAt }
        if let since = waitingSince, proposals.contains(where: { $0.createdAt >= since }) {
            waitingSince = nil
        }
    }

    private func show(_ next: Feedback?) {
        feedbackExpiry?.cancel()
        feedbackExpiry = nil
        feedback = next
        guard let next, !next.isError else { return }
        let wait = waitForFeedbackExpiry
        feedbackExpiry = Task { [weak self] in
            await wait(Self.successFeedbackLifetime)
            guard !Task.isCancelled, let self, self.feedback == next else { return }
            self.feedback = nil
        }
    }

    /// Runs a config change. The daemon's `mcpServersChanged` refreshes the list and reloads sessions.
    private func change(
        _ server: PickyMcpServer,
        run: () async -> Result<Void, PickyMcpServerClient.Failure>,
        onSuccess: () -> Void
    ) async {
        busyNames.insert(server.name)
        show(nil)
        let result = await run()
        busyNames.remove(server.name)
        switch result {
        case .success:
            onSuccess()
        case .failure(let failure):
            show(Feedback(message: L10n.t("hub.mcp.error.operation", server.name, Self.message(for: failure)), isError: true))
        }
    }

    private func replace(_ name: String, _ update: (inout PickyMcpServer) -> Void) {
        guard let index = servers.firstIndex(where: { $0.name == name }) else { return }
        update(&servers[index])
    }

    private static func addMessage(for failure: PickyMcpServerClient.Failure, name: String) -> String {
        switch failure {
        case .rejected(.duplicate, _):
            return L10n.t("hub.mcp.add.error.duplicate", name)
        case .rejected(_, let detail):
            return L10n.t("hub.mcp.add.error.invalid", name, detail)
        default:
            return message(for: failure)
        }
    }

    private static func message(for failure: PickyMcpServerClient.Failure) -> String {
        switch failure {
        case .rejected(_, let detail), .failed(let detail):
            return detail
        case .timedOut:
            return L10n.t("hub.plugins.error.timeout")
        case .disconnected:
            return L10n.t("hub.plugins.error.disconnected")
        }
    }
}
