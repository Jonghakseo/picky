import Foundation

/// The recent and pinned Pickle folders as `settings.json` holds them. The Host keeps the lists now
/// (docs/multi-platform-plan.md step 2e); this copy is read once at launch to show what the user had until the Host holds
/// the lists, and to hand it over. Every Host snapshot is written back to it, but nothing reads it again after the seed.
struct PickyPickleFoldersCopy: Equatable {
    var pinned: [String]
    var recent: [String]
}

@MainActor
protocol PickyRecentPickleFolderStoring {
    func loadCopy() -> PickyPickleFoldersCopy
    /// Write-only: keeps the copy in step with the Host's lists.
    func mirror(pinned: [String], recent: [String])
}

@MainActor
struct PickyNoopRecentPickleFolderStore: PickyRecentPickleFolderStoring {
    nonisolated init() {}

    func loadCopy() -> PickyPickleFoldersCopy { PickyPickleFoldersCopy(pinned: [], recent: []) }
    func mirror(pinned: [String], recent: [String]) {}
}

@MainActor
struct PickySettingsRecentPickleFolderStore: PickyRecentPickleFolderStoring {
    var settingsStore: PickySettingsStore = PickySettingsStore()

    private var persistence: PickySettingsPersistenceCoordinator {
        .shared(for: settingsStore)
    }

    func loadCopy() -> PickyPickleFoldersCopy {
        let settings = settingsStore.load()
        return PickyPickleFoldersCopy(pinned: settings.pinnedPickleCwds, recent: settings.recentPickleCwds)
    }

    func mirror(pinned: [String], recent: [String]) {
        persistence.enqueue(
            mutation: { settings in
                settings.pinnedPickleCwds = pinned
                settings.recentPickleCwds = recent
            },
            completion: { result in
                if case .failure(let error) = result { pickySessionLog("pickle folders mirror failed: \(error)") }
            }
        )
    }
}
