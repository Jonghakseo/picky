//
//  PickyHubDashboardSummaryStore.swift
//  Picky
//
//  Gathers what the dashboard summarizes from other Hub destinations. Waiting
//  questions follow the session list live; scheduled jobs, the memory cleanup
//  proposal, and service sign-ins are read while the dashboard is on screen
//  (`refresh`). Values publish only when they change, so a hidden dashboard
//  does not re-render on every session update.
//

import Combine
import Foundation

@MainActor
final class PickyHubDashboardSummaryStore: ObservableObject {
    @Published private(set) var questions: (count: Int, latest: PickyHubDashboardQuestion)? {
        didSet { recompute() }
    }
    @Published private(set) var jobs: PickyCronJobReadResult?
    @Published private(set) var memoryProposal: (count: Int, summary: String)?
    @Published private(set) var connectors: [PickyConnectorStatus] = []
    /// Derived from the values above; published separately so views compare one Equatable value.
    @Published private(set) var attention: [PickyHubDashboardAttention] = []
    /// The next runs, projected once per `refresh` instead of on every render of the page.
    @Published private(set) var upcoming: [PickyHubDashboardUpcomingRun] = []

    /// How often the on-screen dashboard rereads jobs, cleanup, and sign-ins.
    static let refreshInterval: Duration = .seconds(30)

    private let cronReader: () -> PickyCronJobReader
    /// Nil when the daemon did not answer, which keeps the last known proposal.
    private let loadMemoryDreaming: () async -> PickyMemoryDreamingState?
    private let loadConnectors: () async -> [PickyConnectorStatus]?
    private var cancellables: Set<AnyCancellable> = []

    init(
        sessions: AnyPublisher<[PickyHubDashboardSessionInput], Never>,
        mainAgentHasQuestion: AnyPublisher<Bool, Never>,
        cronReader: @escaping () -> PickyCronJobReader,
        loadMemoryDreaming: @escaping () async -> PickyMemoryDreamingState?,
        loadConnectors: @escaping () async -> [PickyConnectorStatus]?
    ) {
        self.cronReader = cronReader
        self.loadMemoryDreaming = loadMemoryDreaming
        self.loadConnectors = loadConnectors
        sessions
            .combineLatest(mainAgentHasQuestion)
            .map { sessions, main in
                PickyHubDashboardSummaryPolicy.questions(sessions: sessions, mainAgentHasQuestion: main)
                    .map { QuestionsKey(count: $0.count, latest: $0.latest) }
            }
            .removeDuplicates()
            .sink { [weak self] key in
                self?.questions = key.map { ($0.count, $0.latest) }
            }
            .store(in: &cancellables)
    }

    convenience init(dependencies: PickyHubDependencies) {
        let sessionList = dependencies.sessionListViewModel
        let client = dependencies.agentClient
        let settingsStore = dependencies.settingsStore
        self.init(
            sessions: sessionList.$sessions
                .map { cards in
                    cards.map {
                        PickyHubDashboardSessionInput(
                            id: $0.id, title: $0.title, status: $0.status,
                            hasPendingQuestion: $0.pendingExtensionUiRequest != nil, updatedAt: $0.updatedAt
                        )
                    }
                }
                .eraseToAnyPublisher(),
            mainAgentHasQuestion: dependencies.companionManager.mainActivity.$pendingQuestion
                .map { $0 != nil }
                .eraseToAnyPublisher(),
            cronReader: { PickyCronJobReader(preferences: PickyPiInstallation.preferences(from: settingsStore.load())) },
            loadMemoryDreaming: {
                let result = await PickyMemoryClient.request(
                    PickyCommandEnvelope(type: .getMemoryDreaming), client: client, timeoutNanoseconds: 10_000_000_000
                ) { (event, commandID) -> PickyMemoryDreamingStateEvent? in
                    guard case .memoryDreamingState(let result) = event, result.commandId == commandID else { return nil }
                    return result
                }
                guard case .success(let event) = result, event.ok else { return nil }
                return event.state
            },
            loadConnectors: {
                guard case .success(let list) = await PickyConnectorClient.list(client: client, timeoutNanoseconds: 10_000_000_000) else {
                    return nil
                }
                return list
            }
        )
    }

    /// Rereads jobs, the cleanup proposal, and sign-ins. A daemon request that
    /// fails keeps the last known value rather than clearing a line the user
    /// still has to act on.
    func refresh() async {
        let reader = cronReader()
        let readJobs = reader.readWithTitles()
        if readJobs != jobs { jobs = readJobs }
        let nextRuns = PickyHubDashboardSummaryPolicy.upcoming(jobs: readJobs, now: Date())
        if nextRuns != upcoming { upcoming = nextRuns }
        async let memory = loadMemoryDreaming()
        async let services = loadConnectors()
        let (loadedMemory, loadedConnectors) = await (memory, services)
        if let loadedMemory {
            let changes = loadedMemory.proposal?.changes ?? []
            let next = changes.isEmpty ? nil : (count: changes.count, summary: PickyMemoryDreamingStatus.summary(of: changes))
            if next?.count != memoryProposal?.count || next?.summary != memoryProposal?.summary {
                memoryProposal = next
            }
        }
        if let loadedConnectors, loadedConnectors != connectors { connectors = loadedConnectors }
        recompute()
    }

    /// Refreshes now and then every `refreshInterval` until the task is cancelled.
    func refreshWhileActive() async {
        while !Task.isCancelled {
            await refresh()
            do { try await Task.sleep(for: Self.refreshInterval) } catch { return }
        }
    }

    private func recompute() {
        let next = PickyHubDashboardSummaryPolicy.attention(
            questions: questions, jobs: jobs, memoryProposal: memoryProposal, connectors: connectors
        )
        if next != attention { attention = next }
    }

    private struct QuestionsKey: Equatable {
        let count: Int
        let latest: PickyHubDashboardQuestion
    }
}
