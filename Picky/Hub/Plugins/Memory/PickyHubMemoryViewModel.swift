//
//  PickyHubMemoryViewModel.swift
//  Picky
//
//  State for the Hub Memory page: the list, its filters, and edits.
//

import Combine
import Foundation

/// Which memories the list shows.
enum PickyMemoryScopeFilter: Hashable {
    case all
    case user
    case project(String)
}

struct PickyMemoryGroup: Identifiable, Equatable {
    enum Kind: Equatable {
        case user
        case project(PickyMemoryProject)
    }

    let kind: Kind
    let entries: [PickyMemoryEntry]

    var id: String {
        switch kind {
        case .user: "user"
        case .project(let project): "project:\(project.projectId)"
        }
    }
}

/// Filtering and grouping of the memory list.
enum PickyMemoryPresentation {
    /// Shared memories first, then projects by name. Within a group, recall order (profile, log, note)
    /// and then the order in the files. Every whitespace-separated query word must appear in the title,
    /// content, or topic.
    static func groups(
        snapshot: PickyMemorySnapshot,
        query: String,
        scope: PickyMemoryScopeFilter,
        tier: PickyMemoryTier?
    ) -> [PickyMemoryGroup] {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        let visible = snapshot.entries.enumerated().filter { _, entry in
            if let tier, entry.tier != tier { return false }
            switch scope {
            case .all: break
            case .user: if entry.scope != .user { return false }
            case .project(let projectID): if entry.scope != .project || entry.projectId != projectID { return false }
            }
            guard !words.isEmpty else { return true }
            let haystack = "\(entry.title)\n\(entry.content)\n\(entry.topic)".lowercased()
            return words.allSatisfy(haystack.contains)
        }
        .sorted { lhs, rhs in
            let lhsRank = PickyMemoryTier.allCases.firstIndex(of: lhs.element.tier) ?? 0
            let rhsRank = PickyMemoryTier.allCases.firstIndex(of: rhs.element.tier) ?? 0
            return lhsRank == rhsRank ? lhs.offset < rhs.offset : lhsRank < rhsRank
        }
        .map(\.element)

        var groups: [PickyMemoryGroup] = []
        let shared = visible.filter { $0.scope == .user }
        if !shared.isEmpty { groups.append(PickyMemoryGroup(kind: .user, entries: shared)) }
        for project in snapshot.projects.sorted(by: { $0.displayName.localizedStandardCompare($1.displayName) == .orderedAscending }) {
            let entries = visible.filter { $0.scope == .project && $0.projectId == project.projectId }
            if !entries.isEmpty { groups.append(PickyMemoryGroup(kind: .project(project), entries: entries)) }
        }
        return groups
    }
}

@MainActor
final class PickyHubMemoryViewModel: ObservableObject {
    struct Feedback: Equatable {
        let message: String
        let isError: Bool
    }

    @Published private(set) var snapshot: PickyMemorySnapshot?
    @Published private(set) var isLoading = false
    @Published private(set) var loadError: String?
    @Published var query = ""
    @Published var scopeFilter: PickyMemoryScopeFilter = .all
    @Published var tierFilter: PickyMemoryTier?
    @Published var feedback: Feedback?

    private let client: any PickyAgentClient
    private var refreshGeneration = 0

    init(client: any PickyAgentClient, snapshot: PickyMemorySnapshot? = nil) {
        self.client = client
        self.snapshot = snapshot
    }

    var hasLoaded: Bool { snapshot != nil }
    var groups: [PickyMemoryGroup] {
        guard let snapshot else { return [] }
        return PickyMemoryPresentation.groups(snapshot: snapshot, query: query, scope: scopeFilter, tier: tierFilter)
    }

    func refresh() async {
        refreshGeneration += 1
        let generation = refreshGeneration
        isLoading = true
        let result = await PickyMemoryClient.list(client: client)
        // A later refresh owns the published state.
        guard generation == refreshGeneration else { return }
        isLoading = false
        switch result {
        case .success(let snapshot):
            self.snapshot = snapshot
            loadError = nil
            if case .project(let projectID) = scopeFilter, !snapshot.projects.contains(where: { $0.projectId == projectID }) {
                scopeFilter = .all
            }
        case .failure(let failure):
            loadError = Self.message(for: failure)
        }
    }

    /// Returns the error to show in the editor, or nil when the memory was saved.
    func save(_ draft: PickyMemoryDraft, replacing entry: PickyMemoryEntry?) async -> String? {
        feedback = nil
        switch await PickyMemoryClient.save(draft, replacing: entry?.memoryId, client: client) {
        case .success:
            feedback = Feedback(message: L10n.t(entry == nil ? "hub.memory.feedback.added" : "hub.memory.feedback.saved", draft.title.trimmingCharacters(in: .whitespacesAndNewlines)), isError: false)
            await refresh()
            return nil
        case .failure(let failure):
            if case .rejected(code: .notFound, _) = failure { await refresh() }
            return Self.message(for: failure)
        }
    }

    func delete(_ entry: PickyMemoryEntry) async {
        feedback = nil
        switch await PickyMemoryClient.delete(memoryID: entry.memoryId, client: client) {
        case .success:
            feedback = Feedback(message: L10n.t("hub.memory.feedback.deleted", entry.title), isError: false)
        case .failure(let failure):
            feedback = Feedback(message: L10n.t("hub.memory.error.delete", Self.message(for: failure)), isError: true)
        }
        await refresh()
    }

    /// The memory as the list has it now, for a dialog that stays open while its locks change.
    func entry(withID memoryID: String) -> PickyMemoryEntry? {
        snapshot?.entries.first { $0.memoryId == memoryID }
    }

    var lockedMemoryCount: Int { snapshot?.entries.filter { !($0.locks?.isEmpty ?? true) }.count ?? 0 }

    /// Turns one cleanup lock of a memory on or off. Returns the error to show, or nil when it was saved.
    func setLock(_ kind: PickyMemoryLockKind, on entry: PickyMemoryEntry, to isOn: Bool) async -> String? {
        var locks = (self.entry(withID: entry.memoryId) ?? entry).locks ?? PickyMemoryLocks()
        locks[kind] = isOn
        let result = await PickyMemoryClient.setLocks(locks, memoryID: entry.memoryId, client: client)
        await refresh()
        if case .failure(let failure) = result { return Self.message(for: failure) }
        return nil
    }

    func displayName(forProject projectID: String?) -> String {
        guard let projectID else { return L10n.t("hub.memory.scope.user") }
        return snapshot?.projects.first { $0.projectId == projectID }?.displayName ?? projectID
    }

    static func message(for failure: PickyMemoryClient.Failure) -> String {
        switch failure {
        case .rejected(code: .duplicateTitle, _): L10n.t("hub.memory.error.duplicateTitle")
        case .rejected(code: .notFound, _): L10n.t("hub.memory.error.notFound")
        case .rejected(code: .busy, _): L10n.t("hub.memory.error.busy")
        case .rejected(code: .invalid, _): L10n.t("hub.memory.error.invalid")
        case .rejected(_, let detail): detail
        case .timedOut: L10n.t("hub.memory.error.timedOut")
        case .disconnected: L10n.t("hub.plugins.error.disconnected")
        case .failed(let detail): detail
        }
    }
}
