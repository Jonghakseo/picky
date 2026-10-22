import Foundation
import Testing
@testable import Picky

struct PickySettingsPersistenceCoordinatorTests {
    @MainActor
    @Test func workerRunsSettingsMutationOffMainThreadAndPreservesQueuedPatches() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: store)

        persistence.enqueue {
            guard !Thread.isMainThread else { throw WorkerTestError.ranOnMainThread }
            $0.appearance = .light
        }
        persistence.enqueue {
            guard !Thread.isMainThread else { throw WorkerTestError.ranOnMainThread }
            $0.cursor.showPiCursor = false
        }
        await persistence.flush()

        let saved = try store.loadStrict()
        #expect(saved.appearance == .light)
        #expect(!saved.cursor.showPiCursor)
    }

    @MainActor
    @Test func durableMutationCompletesAfterAtomicFileWriteAndInvalidJSONFailsClosed() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: store)

        let committed = try await persistence.persist {
            $0.notifications.notifyOnCompleted = true
        }
        #expect(committed.notifications.notifyOnCompleted)
        #expect(try store.loadStrict().notifications.notifyOnCompleted)

        let invalid = Data("not json".utf8)
        try invalid.write(to: store.url, options: .atomic)
        do {
            _ = try await persistence.persist { $0.appearance = .light }
            Issue.record("Expected an invalid existing settings file to fail closed")
        } catch {}
        #expect(try Data(contentsOf: store.url) == invalid)
    }

    @MainActor
    @Test func missingSettingsFileUsesDefaultsBeforeApplyingPatch() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: store)

        let committed = try await persistence.persist { $0.appearance = .light }

        #expect(committed.appearance == .light)
        #expect(try store.loadStrict().appearance == .light)
    }

    @MainActor
    @Test func failedWriteDoesNotEmitSettingsDidSaveNotification() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: store)
        try FileManager.default.createDirectory(at: store.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: store.url, options: .atomic)
        var notificationCount = 0
        let observer = NotificationCenter.default.addObserver(
            forName: .pickySettingsDidSave,
            object: nil,
            queue: nil
        ) { _ in
            notificationCount += 1
        }
        defer { NotificationCenter.default.removeObserver(observer) }

        persistence.enqueue(notification: .settingsDidSave) { $0.appearance = .light }
        await persistence.flush()

        #expect(notificationCount == 0)
        #expect(try Data(contentsOf: store.url) == Data("not json".utf8))
    }

    @MainActor
    @Test func delayedFirstWritePreservesFIFOAndFlushHighWaterMark() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let gate = PickySettingsTransactionGate()
        let persistence = PickySettingsPersistenceCoordinator(store: store, transactionObserver: { gate.observe() })
        let firstFlush = CallbackLatch()
        let allFlush = CallbackLatch()

        persistence.enqueue { $0.appearance = .light }
        try await gate.waitUntilStarted(1)
        persistence.flush { firstFlush.signal() }
        persistence.enqueue { $0.appearance = .dark }

        gate.releaseOne()
        try await firstFlush.wait()
        #expect(try store.loadStrict().appearance == .light)

        try await gate.waitUntilStarted(2)
        persistence.flush { allFlush.signal() }
        gate.releaseOne()
        try await allFlush.wait()
        #expect(try store.loadStrict().appearance == .dark)
    }

    @MainActor
    @Test func quiescentDrainIncludesAdmissionsMadeWhileDrainIsActive() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let gate = PickySettingsTransactionGate()
        let persistence = PickySettingsPersistenceCoordinator(store: store, transactionObserver: { gate.observe() })
        let drainLatch = CallbackLatch()
        var drainSucceeded: Bool?

        persistence.enqueue { $0.appearance = .light }
        try await gate.waitUntilStarted(1)
        persistence.drain { result in
            drainSucceeded = (try? result.get()) != nil
            drainLatch.signal()
        }
        persistence.enqueue { $0.cursor.showPiCursor = false }

        gate.releaseOne()
        try await gate.waitUntilStarted(2)
        await Task.yield()
        #expect(!drainLatch.isSignaled)

        gate.releaseOne()
        try await drainLatch.wait()
        #expect(drainSucceeded == true)
        #expect(!(try store.loadStrict().cursor.showPiCursor))
    }

    @MainActor
    @Test func quiescentDrainReportsWorkerFailure() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        try FileManager.default.createDirectory(at: store.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: store.url, options: .atomic)
        let persistence = PickySettingsPersistenceCoordinator(store: store)
        let drainLatch = CallbackLatch()
        var drainSucceeded: Bool?

        persistence.enqueue { $0.appearance = .light }
        persistence.drain { result in
            drainSucceeded = (try? result.get()) != nil
            drainLatch.signal()
        }
        try await drainLatch.wait()

        #expect(drainSucceeded == false)
        #expect(try Data(contentsOf: store.url) == Data("not json".utf8))
    }

    @MainActor
    @Test func thePickleFoldersCopyIsReadWithoutRewritingAndMirroredWriteOnly() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        var stored = store.load()
        stored.pinnedPickleCwds = ["/tmp/pinned"]
        stored.recentPickleCwds = ["/tmp/second", "/tmp/first"]
        try store.save(stored)
        let folderStore = PickySettingsRecentPickleFolderStore(settingsStore: store)

        #expect(folderStore.loadCopy() == PickyPickleFoldersCopy(pinned: ["/tmp/pinned"], recent: ["/tmp/second", "/tmp/first"]))

        // Two Host snapshots in a row: the later one is what the file ends up holding.
        folderStore.mirror(pinned: ["/tmp/pinned", "/tmp/second"], recent: ["/tmp/first"])
        folderStore.mirror(pinned: ["/tmp/pinned"], recent: ["/tmp/new", "/tmp/first"])
        await PickySettingsPersistenceCoordinator.shared(for: store).flush()
        let saved = try store.loadStrict()
        #expect(saved.pinnedPickleCwds == ["/tmp/pinned"])
        #expect(saved.recentPickleCwds == ["/tmp/new", "/tmp/first"])
    }

    @MainActor
    @Test func theDockLayoutCopyIsReadWithoutRewritingAndMirroredWriteOnly() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        var stored = settingsStore.load()
        stored.dockLayout = PickyDockLayout(entries: [
            .session(id: "loose"),
            .group(PickyDockGroup(id: "work", memberSessionIDs: ["a", "b"], isCollapsed: true)),
        ])
        stored.hudDockGroupsExpandedForListDock = false
        try settingsStore.save(stored)
        let dockStore = PickySettingsDockLayoutStore(settingsStore: settingsStore)

        // Reading is only reading: the copy comes back as the user had it, with the migration still owed to the Host.
        let copy = dockStore.loadCopy()
        #expect(copy.layout == stored.dockLayout)
        #expect(copy.needsExpandMigration)
        await PickySettingsPersistenceCoordinator.shared(for: settingsStore).flush()
        let untouched = try settingsStore.loadStrict()
        #expect(untouched.dockLayout == stored.dockLayout)
        #expect(!untouched.hudDockGroupsExpandedForListDock)

        // The Host's layout is written back, and the flag settles only when the Host took the migration.
        let hostLayout = PickyDockLayout(entries: [.group(PickyDockGroup(id: "work", memberSessionIDs: ["a", "b"], isCollapsed: false)), .session(id: "loose")])
        dockStore.mirror(hostLayout)
        dockStore.markExpandMigrationDone()
        await PickySettingsPersistenceCoordinator.shared(for: settingsStore).flush()
        let mirrored = try settingsStore.loadStrict()
        #expect(mirrored.dockLayout == hostLayout)
        #expect(mirrored.hudDockGroupsExpandedForListDock)
        #expect(!dockStore.loadCopy().needsExpandMigration)
    }

    @MainActor
    @Test func settingsViewModelRebasesEditMadeWhileEarlierSaveIsInFlight() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let gate = PickySettingsTransactionGate()
        let persistence = PickySettingsPersistenceCoordinator(store: store, transactionObserver: { gate.observe() })
        let viewModel = PickySettingsViewModel(store: store, persistence: persistence)

        let firstFlush = CallbackLatch()
        let allFlush = CallbackLatch()
        viewModel.settings.notifications.notifyOnCompleted = true
        viewModel.save()
        try await gate.waitUntilStarted(1)
        persistence.flush { firstFlush.signal() }

        viewModel.settings.cursor.showPiCursor = false
        viewModel.save()
        #expect(viewModel.isSaving)

        gate.releaseOne()
        try await firstFlush.wait()
        #expect(viewModel.isSaving)
        #expect(viewModel.settings.notifications.notifyOnCompleted)
        #expect(!viewModel.settings.cursor.showPiCursor)
        #expect(try store.loadStrict().cursor.showPiCursor)

        try await gate.waitUntilStarted(2)
        persistence.flush { allFlush.signal() }
        gate.releaseOne()
        try await allFlush.wait()
        #expect(!viewModel.isSaving)
        #expect(!(try store.loadStrict().cursor.showPiCursor))
    }

    @MainActor
    @Test func settingsViewModelPersistsRapidReversalToDurableValue() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let gate = PickySettingsTransactionGate()
        let persistence = PickySettingsPersistenceCoordinator(store: store, transactionObserver: { gate.observe() })
        let viewModel = PickySettingsViewModel(store: store, persistence: persistence)
        let allFlush = CallbackLatch()

        #expect(viewModel.settings.cursor.showPiCursor)
        viewModel.settings.cursor.showPiCursor = false
        viewModel.save()
        try await gate.waitUntilStarted(1)

        viewModel.settings.cursor.showPiCursor = true
        viewModel.save()
        persistence.flush { allFlush.signal() }

        gate.releaseOne()
        try await gate.waitUntilStarted(2)
        gate.releaseOne()
        try await allFlush.wait()

        #expect(try store.loadStrict().cursor.showPiCursor)
    }

    @MainActor
    @Test func settingsViewModelPreservesNewerExternalLeafDuringOverlappingSave() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let gate = PickySettingsTransactionGate()
        let persistence = PickySettingsPersistenceCoordinator(store: store, transactionObserver: { gate.observe() })
        let viewModel = PickySettingsViewModel(store: store, persistence: persistence)
        let allFlush = CallbackLatch()

        viewModel.settings.cursor.showPiCursor = false
        viewModel.save()
        try await gate.waitUntilStarted(1)

        persistence.enqueue { $0.cursor.showPiCursor = true }
        viewModel.settings.appearance = .light
        viewModel.save()
        persistence.flush { allFlush.signal() }

        gate.releaseOne()
        try await gate.waitUntilStarted(2)
        gate.releaseOne()
        try await gate.waitUntilStarted(3)
        gate.releaseOne()
        try await allFlush.wait()

        let committed = try store.loadStrict()
        #expect(committed.cursor.showPiCursor)
        #expect(committed.appearance == .light)
    }

    @MainActor
    @Test func invalidMainAgentNameFailsClosedAndLeavesTheFileUntouched() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: store)
        _ = try await persistence.persist { $0.mainAgentDisplayName = "루미" }
        let before = try Data(contentsOf: store.url)

        for invalid in ["", "Lu\nmi", String(repeating: "가", count: 25)] {
            do {
                _ = try await persistence.persist { $0.mainAgentDisplayName = invalid }
                Issue.record("Expected the invalid name to be rejected")
            } catch is PickySettingsValidationError {}
        }

        #expect(try Data(contentsOf: store.url) == before)
    }

    @MainActor
    @Test func nameAndUnrelatedSettingsAdmittedBackToBackBothSurvive() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: store)

        persistence.enqueue {
            $0.mainAgentDisplayName = "루미"
            $0.mainAgentNameSetupCompleted = true
        }
        persistence.enqueue { $0.appearance = .light }
        await persistence.flush()

        let saved = try store.loadStrict()
        #expect(saved.mainAgentDisplayName == "루미")
        #expect(saved.mainAgentNameSetupCompleted)
        #expect(saved.appearance == .light)
    }

    private func makeRoot() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-persistence-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    private enum WorkerTestError: Error {
        case ranOnMainThread
    }
}

final class PickySettingsTransactionGate: @unchecked Sendable {
    private let lock = NSLock()
    private let permits = DispatchSemaphore(value: 0)
    private var startedCount = 0
    private var waiters: [(id: UUID, count: Int, continuation: CheckedContinuation<Void, Never>)] = []

    func observe() {
        lock.lock()
        startedCount += 1
        let ready = waiters.filter { $0.count <= startedCount }
        waiters.removeAll { $0.count <= startedCount }
        lock.unlock()
        ready.forEach { $0.continuation.resume() }
        permits.wait()
    }

    func waitUntilStarted(_ count: Int) async throws {
        let waiterID = UUID()
        try await withPickyTestTimeout("settings persistence transaction \(count)") {
            await self.waitForStart(count, waiterID: waiterID)
        }
    }

    private func waitForStart(_ count: Int, waiterID: UUID) async {
        await withTaskCancellationHandler(operation: {
            await withCheckedContinuation { continuation in
                let shouldResume = lock.withLock {
                    if startedCount >= count {
                        return true
                    }
                    waiters.append((waiterID, count, continuation))
                    return false
                }
                if shouldResume {
                    continuation.resume()
                }
            }
        }, onCancel: {
            cancelWaiter(waiterID)
        })
    }

    private func cancelWaiter(_ waiterID: UUID) {
        let waiter = lock.withLock { () -> CheckedContinuation<Void, Never>? in
            guard let index = waiters.firstIndex(where: { $0.id == waiterID }) else { return nil }
            return waiters.remove(at: index).continuation
        }
        waiter?.resume()
    }

    func releaseOne() {
        permits.signal()
    }
}

@MainActor
private final class CallbackLatch {
    private(set) var isSignaled = false
    private var continuation: CheckedContinuation<Void, Never>?

    func signal() {
        guard !isSignaled else { return }
        isSignaled = true
        continuation?.resume()
        continuation = nil
    }

    func wait() async throws {
        try await withPickyTestTimeout("settings persistence callback") {
            await self.waitForSignal()
        }
    }

    private func waitForSignal() async {
        guard !isSignaled else { return }
        await withTaskCancellationHandler(operation: {
            await withCheckedContinuation { continuation in
                if isSignaled {
                    continuation.resume()
                } else {
                    self.continuation = continuation
                }
            }
        }, onCancel: {
            Task { @MainActor in self.cancelWait() }
        })
    }

    private func cancelWait() {
        continuation?.resume()
        continuation = nil
    }
}
