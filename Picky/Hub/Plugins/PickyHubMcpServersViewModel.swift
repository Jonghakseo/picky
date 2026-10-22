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
    @Published var feedback: Feedback?

    private let client: any PickyAgentClient
    private var refreshGeneration = 0
    private var eventTask: Task<Void, Never>?

    init(client: any PickyAgentClient) {
        self.client = client
        let stream = client.events
        eventTask = Task { [weak self] in
            for await event in stream {
                guard case .protocolEvent(let envelope) = event, case .mcpServersChanged = envelope.event else { continue }
                self?.configChanged()
            }
        }
    }

    deinit {
        eventTask?.cancel()
    }

    /// Before the first load the page's own `.task` loads the list. A later
    /// refresh supersedes an earlier one, so overlapping changes publish once.
    private func configChanged() {
        guard hasLoaded else { return }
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
            self.feedback = Feedback(message: L10n.t("hub.mcp.feedback.removed", server.name), isError: false)
        }
    }

    func signIn(_ server: PickyMcpServer) async {
        busyNames.insert(server.name)
        signingInName = server.name
        feedback = nil
        let result = await PickyMcpServerClient.signIn(name: server.name, client: client)
        signingInName = nil
        busyNames.remove(server.name)
        switch result {
        case .success:
            feedback = Feedback(message: L10n.t("hub.mcp.feedback.signedIn", server.name), isError: false)
        case .failure(let failure):
            feedback = Feedback(message: L10n.t("hub.mcp.error.signIn", server.name, Self.message(for: failure)), isError: true)
        }
        await refresh()
    }

    func signOut(_ server: PickyMcpServer) async {
        busyNames.insert(server.name)
        feedback = nil
        let result = await PickyMcpServerClient.signOut(name: server.name, client: client)
        busyNames.remove(server.name)
        switch result {
        case .success:
            feedback = Feedback(message: L10n.t("hub.mcp.feedback.signedOut", server.name), isError: false)
        case .failure(let failure):
            feedback = Feedback(message: L10n.t("hub.mcp.error.operation", server.name, Self.message(for: failure)), isError: true)
        }
        await refresh()
    }

    /// Runs a config change. The daemon's `mcpServersChanged` refreshes the list and reloads sessions.
    private func change(
        _ server: PickyMcpServer,
        run: () async -> Result<Void, PickyMcpServerClient.Failure>,
        onSuccess: () -> Void
    ) async {
        busyNames.insert(server.name)
        feedback = nil
        let result = await run()
        busyNames.remove(server.name)
        switch result {
        case .success:
            onSuccess()
        case .failure(let failure):
            feedback = Feedback(message: L10n.t("hub.mcp.error.operation", server.name, Self.message(for: failure)), isError: true)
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
