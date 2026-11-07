//
//  PickyHubConnectorsViewModel.swift
//  Picky
//
//  State for the Services section of the Hub Plugins page. The primary daemon
//  broadcasts `connectorsChanged` whenever a connector may have changed (a
//  sign-in started or ended, a disconnect, a refresh that found an expired
//  login, an edit of Pi's mcp.json for Notion), so the list refreshes on that
//  announcement. A Google sign-in asks this app to open the browser through
//  `connectorAuthUrlRequested`; Notion's sign-in opens it from the daemon.
//
//  The cards start from the last list this Mac saw and the page refreshes it
//  in the background, so opening the page shows no loading row once any list
//  has been received.
//

import AppKit
import Combine
import Foundation

@MainActor
final class PickyHubConnectorsViewModel: ObservableObject {
    @Published private(set) var connectors: [PickyConnectorStatus] = []
    @Published private(set) var isLoading = false
    @Published private(set) var hasLoaded = false
    @Published private(set) var loadError: String?
    /// Connectors with a connect in flight from this app.
    @Published private(set) var connectingIDs: Set<PickyConnectorID> = []
    /// Connectors with a disconnect in flight.
    @Published private(set) var busyIDs: Set<PickyConnectorID> = []
    /// The last failure per connector, cleared when the next operation starts.
    @Published private(set) var errors: [PickyConnectorID: String] = [:]
    /// The Pickle this app started to set up Gmail. In memory only: after a restart the card shows Gmail's own state.
    @Published private(set) var gmailSetupPickleID: String?
    /// Whether that Pickle is still working. Set by the page, which can see the Pickles.
    var isPickleWorking: (String) -> Bool = { _ in false }

    private let client: any PickyAgentClient
    private let openURL: (URL) -> Void
    private let cache: PickyHubConnectorStatusCache
    private var refreshGeneration = 0
    /// Whether this page has asked the daemon yet. A cached list counts as loaded but not as revalidated.
    private var hasRevalidated = false
    private var eventTask: Task<Void, Never>?

    init(
        client: any PickyAgentClient,
        openURL: @escaping (URL) -> Void = { url in
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
            NSWorkspace.shared.open(url)
        },
        cache: PickyHubConnectorStatusCache = .userDefaults
    ) {
        self.client = client
        self.openURL = openURL
        self.cache = cache
        if let cached = cache.load(), !cached.isEmpty {
            connectors = Self.ordered(cached)
            hasLoaded = true
        }
        let stream = client.events
        eventTask = Task { [weak self] in
            for await event in stream {
                guard case .protocolEvent(let envelope) = event else { continue }
                switch envelope.event {
                case .connectorsChanged:
                    self?.connectorsChanged()
                case .connectorAuthUrlRequested(let request):
                    self?.openAuthURL(request)
                default:
                    continue
                }
            }
        }
    }

    deinit {
        eventTask?.cancel()
    }

    /// Services whose sign-in works now, for the count on the Services heading (GitHub is added there). An expired sign-in is not counted.
    var connectedCount: Int {
        connectors.filter { $0.state == .connected || $0.state == .partial }.count
    }

    func status(of id: PickyConnectorID) -> PickyConnectorStatus {
        connectors.first { $0.id == id } ?? PickyConnectorStatus(id: id, state: .disconnected)
    }

    func presentation(for id: PickyConnectorID) -> PickyConnectorCardPresentation {
        PickyConnectorCardPresentation.make(
            status(of: id),
            isConnecting: connectingIDs.contains(id),
            isBusy: busyIDs.contains(id),
            feedbackError: errors[id],
            isSetupPickleWorking: id == .gmail && gmailSetupPickleID.map(isPickleWorking) == true
        )
    }

    /// Hands the Gmail setup to a new Pickle. `launch` creates it and returns its id.
    func startGmailSetupPickle(_ launch: () async throws -> String) async {
        errors[.gmail] = nil
        do {
            gmailSetupPickleID = try await launch()
        } catch {
            errors[.gmail] = L10n.t("hub.connectors.gmail.error.pickle", error.localizedDescription).trimmingCharacters(in: .whitespaces)
        }
    }

    /// Before the first load the page's own `.task` loads the list. A later
    /// refresh supersedes an earlier one, so overlapping changes publish once.
    private func connectorsChanged() {
        guard hasRevalidated else { return }
        Task { await refresh() }
    }

    /// Called when the page appears: asks the daemon once per page open, keeping the cached cards on screen meanwhile.
    func revalidateIfNeeded() async {
        guard !hasRevalidated else { return }
        await refresh()
    }

    /// Only the browser sign-in this app started may open a page, and only over https.
    private func openAuthURL(_ request: PickyConnectorAuthUrlRequestedEvent) {
        guard connectingIDs.contains(request.connectorId),
              let url = URL(string: request.url),
              url.scheme?.lowercased() == "https" else { return }
        openURL(url)
    }

    func refresh() async {
        refreshGeneration += 1
        hasRevalidated = true
        let generation = refreshGeneration
        isLoading = true
        loadError = nil
        let result = await PickyConnectorClient.list(client: client)
        // A later refresh owns the published state.
        guard generation == refreshGeneration else { return }
        isLoading = false
        hasLoaded = true
        switch result {
        case .success(let listing):
            connectors = Self.ordered(listing)
            cache.save(connectors)
            // Once Gmail works, the setup Pickle has nothing left to show on the card.
            if status(of: .gmail).state == .connected { gmailSetupPickleID = nil }
        case .failure(let failure):
            loadError = Self.message(for: failure)
        }
    }

    /// Starts a browser sign-in and waits for it to end. `googleServices` is ignored for Notion.
    func connect(_ id: PickyConnectorID, googleServices: [PickyGoogleService]? = nil) async {
        guard !connectingIDs.contains(id) else { return }
        connectingIDs.insert(id)
        errors[id] = nil
        let result = await PickyConnectorClient.connect(id, googleServices: id == .google ? googleServices : nil, client: client)
        connectingIDs.remove(id)
        if case .failure(let failure) = result, let message = Self.connectMessage(for: failure) {
            errors[id] = message
        }
        await refresh()
    }

    /// Ends the wait of a sign-in in progress. The pending `connect` then finishes as cancelled, without an error.
    func cancelConnect(_ id: PickyConnectorID) async {
        guard connectingIDs.contains(id) else { return }
        await PickyConnectorClient.cancelSignIn(id, client: client)
    }

    func disconnect(_ id: PickyConnectorID) async {
        busyIDs.insert(id)
        errors[id] = nil
        let result = await PickyConnectorClient.disconnect(id, client: client)
        busyIDs.remove(id)
        if case .failure(let failure) = result {
            errors[id] = L10n.t("hub.connectors.error.disconnect", Self.message(for: failure)).trimmingCharacters(in: .whitespaces)
        }
        await refresh()
    }

    /// Turns the Gmail confirmation on or off. The switch moves at once; a failure puts it back and says so on the card.
    func setGmailConfirmation(_ isOn: Bool) async {
        guard let index = connectors.firstIndex(where: { $0.id == .gmail }) else { return }
        let previous = connectors[index].confirmGmail
        errors[.gmail] = nil
        connectors[index].confirmGmail = isOn
        switch await PickyConnectorClient.setGmailConfirmation(isOn, client: client) {
        case .success:
            await refresh()
        case .failure(let failure):
            if let current = connectors.firstIndex(where: { $0.id == .gmail }) { connectors[current].confirmGmail = previous }
            errors[.gmail] = L10n.t("hub.connectors.error.confirmGmail", Self.message(for: failure)).trimmingCharacters(in: .whitespaces)
        }
    }

    /// What became of a Gmail client file the user dropped or picked.
    enum GmailClientFileOutcome: Equatable {
        /// Saved. The project named in the file, when it named one.
        case saved(projectId: String?)
        /// Refused or not saved. The sentence says what to do.
        case rejected(String)
    }

    /// Hands the text of a `client_secret_….json` to agentd, which checks it and keeps it in the Keychain.
    func setGmailClient(fileText: String) async -> GmailClientFileOutcome {
        errors[.gmail] = nil
        let result = await PickyConnectorClient.setGmailClient(fileText: fileText, client: client)
        await refresh()
        switch result {
        case .success(let status):
            return .saved(projectId: status?.clientProjectId ?? self.status(of: .gmail).clientProjectId)
        case .failure(.rejected(.wrongClientType, _)):
            return .rejected(L10n.t("hub.connectors.gmail.file.wrongType"))
        case .failure(.rejected(.invalidClientFile, _)):
            return .rejected(L10n.t("hub.connectors.gmail.file.invalid"))
        case .failure(let failure):
            return .rejected(L10n.t("hub.connectors.gmail.file.failed", Self.message(for: failure)).trimmingCharacters(in: .whitespaces))
        }
    }

    private static func ordered(_ statuses: [PickyConnectorStatus]) -> [PickyConnectorStatus] {
        PickyConnectorID.allCases.compactMap { id in statuses.first { $0.id == id } }
    }

    /// Notion's tools are the tools of its MCP server, which Pi lists by the server's URL.
    func notionServer() async -> PickyMcpServer? {
        guard case .success(let listing) = await PickyMcpServerClient.list(client: client) else {
            errors[.notion] = L10n.t("hub.connectors.error.tools")
            return nil
        }
        let server = listing.servers.first(where: Self.isConnectorServer)
        if server == nil { errors[.notion] = L10n.t("hub.connectors.error.tools") }
        return server
    }

    /// The MCP server behind a service card. Today only Notion has one.
    static func isConnectorServer(_ server: PickyMcpServer) -> Bool {
        sameURL(server.transport, "https://mcp.notion.com/mcp")
    }

    private static func sameURL(_ lhs: String, _ rhs: String) -> Bool {
        func normalized(_ value: String) -> String {
            var text = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            while text.hasSuffix("/") { text.removeLast() }
            return text
        }
        return normalized(lhs) == normalized(rhs)
    }

    /// Nil when nothing needs saying: a cancel is the user's own choice.
    private static func connectMessage(for failure: PickyConnectorClient.Failure) -> String? {
        switch failure {
        case .rejected(let code, _):
            switch code {
            case .cancelled: return nil
            case .timeout: return L10n.t("hub.connectors.error.timeout")
            case .denied: return L10n.t("hub.connectors.error.denied")
            case .alreadyConnecting: return L10n.t("hub.connectors.error.alreadyConnecting")
            case .clientNotConfigured: return L10n.t("hub.connectors.status.unavailable.client")
            case .secretStoreUnavailable: return L10n.t("hub.connectors.status.unavailable.secretStore")
            case .invalidClientFile: return L10n.t("hub.connectors.gmail.file.invalid")
            case .wrongClientType: return L10n.t("hub.connectors.gmail.file.wrongType")
            // The daemon's own wording is English and for the log; the card says what to do next.
            case .failed, nil: return L10n.t("hub.connectors.error.connect")
            }
        case .failed:
            return L10n.t("hub.connectors.error.connect")
        case .timedOut, .disconnected:
            return L10n.t("hub.connectors.error.connect.reason", message(for: failure))
        }
    }

    private static func message(for failure: PickyConnectorClient.Failure) -> String {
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
