import Combine
import Foundation
import Testing
@testable import Picky

/// Exercises the real identity store against the real settings persistence
/// (temp directory, FIFO, atomic write). Only the daemon ACK boundary is fake.
@MainActor
struct PickyMainAgentIdentityStoreTests {
    // MARK: - Durable state

    @Test func freshInstallNeedsNamingAndSavingPersistsNameAndCompletionTogether() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore)

        #expect(identity.needsNameSetup)
        #expect(identity.canEdit)
        #expect(identity.displayName == "Picky")

        try await identity.save(name: " 루미 ")

        let saved = try settingsStore.loadStrict()
        #expect(saved.mainAgentDisplayName == "루미")
        #expect(saved.mainAgentNameSetupCompleted)
        #expect(identity.displayName == "루미")
        #expect(!identity.needsNameSetup)
    }

    @Test func choosingTheDefaultNameStillCompletesNaming() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore)

        try await identity.save(name: "Picky")

        #expect(try settingsStore.loadStrict().mainAgentNameSetupCompleted)
        #expect(!identity.needsNameSetup)
    }

    @Test func otherSettingsSavedBeforeNamingDoNotLoseTheNamingPrompt() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: settingsStore)
        let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore, persistence: persistence)

        _ = try await persistence.persist(notification: .settingsDidSave) { $0.appearance = .light }

        #expect(!(try settingsStore.loadStrict().mainAgentNameSetupCompleted))
        #expect(identity.needsNameSetup)
    }

    @Test func settingsWrittenBeforeNamingExistedAreTreatedAsAlreadyNamed() throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        try writeSettingsJSON(settingsStore, removing: ["mainAgentDisplayName", "mainAgentNameSetupCompleted"])

        let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore)

        #expect(identity.displayName == "Picky")
        #expect(identity.setupCompleted)
        #expect(!identity.needsNameSetup)
    }

    @Test func malformedStoredNameKeepsTheFileIntactUntilSettingsAreExplicitlySaved() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        for bad: Any in [42, "Lu\nmi", String(repeating: "가", count: 25)] {
            try writeSettingsJSON(settingsStore, mutate: {
                $0["mainAgentDisplayName"] = bad
                $0["mainAgentNameSetupCompleted"] = true
                $0["appearance"] = "light"
            })

            let originalBytes = try Data(contentsOf: settingsStore.url)
            let persistence = PickySettingsPersistenceCoordinator.shared(for: settingsStore)
            let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore, persistence: persistence)

            #expect(identity.displayName == "Picky")
            #expect(identity.loadError == nil)
            #expect(try settingsStore.loadStrict().appearance == .light)
            #expect(try Data(contentsOf: settingsStore.url) == originalBytes)

            _ = try await persistence.persist { $0.appearance = .dark }
            let saved = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: settingsStore.url)) as? [String: Any])
            #expect(saved["mainAgentDisplayName"] as? String == "Picky")
            #expect(try settingsStore.loadStrict().appearance == .dark)
        }
    }

    @Test func unreadableSettingsAreNeverTreatedAsAFreshInstallAndStayUntouched() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        try FileManager.default.createDirectory(at: settingsStore.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let corrupt = Data("{ not json".utf8)
        try corrupt.write(to: settingsStore.url)
        let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore)

        #expect(identity.loadError != nil)
        #expect(!identity.needsNameSetup)
        #expect(!identity.canEdit)
        await #expect(throws: PickyMainAgentIdentityStore.SaveError.unavailable) {
            try await identity.save(name: "루미")
        }
        #expect(try Data(contentsOf: settingsStore.url) == corrupt)

        // Repairing the file and retrying recovers without a restart.
        try writeSettingsJSON(settingsStore, mutate: {
            $0["mainAgentDisplayName"] = "루미"
            $0["mainAgentNameSetupCompleted"] = true
        })
        identity.reload()
        #expect(identity.loadError == nil)
        #expect(identity.canEdit)
        #expect(identity.displayName == "루미")
    }

    @Test func rejectedInputAndFailedWritesLeaveTheFileAndPublishedNameUnchanged() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore)
        try await identity.save(name: "루미")
        let before = try Data(contentsOf: settingsStore.url)

        await #expect(throws: PickyMainAgentNamePolicy.ValidationError.empty) {
            try await identity.save(name: "   ")
        }
        await #expect(throws: PickyMainAgentNamePolicy.ValidationError.tooLong) {
            try await identity.save(name: String(repeating: "가", count: 25))
        }
        #expect(try Data(contentsOf: settingsStore.url) == before)

        // A different setting that no longer validates rejects the whole
        // transaction; the name is not applied behind the user's back.
        try writeSettingsJSON(settingsStore, mutate: {
            $0["mainAgentDisplayName"] = "루미"
            $0["mainAgentNameSetupCompleted"] = true
            $0["mainAgentCwd"] = root.appendingPathComponent("deleted-folder").path
        })
        let invalidFile = try Data(contentsOf: settingsStore.url)
        await #expect(throws: PickySettingsValidationError.self) {
            try await identity.save(name: "하나")
        }
        #expect(try Data(contentsOf: settingsStore.url) == invalidFile)
        #expect(identity.displayName == "루미")
    }

    @Test func savingTheSameNameAgainWritesNothing() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let counter = TransactionCounter()
        let persistence = PickySettingsPersistenceCoordinator(store: settingsStore, transactionObserver: { counter.increment() })
        let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore, persistence: persistence)
        try await identity.save(name: "루미")
        #expect(counter.value == 1)

        try await identity.save(name: "루미")
        try await identity.save(name: " 루미")

        #expect(counter.value == 1)
    }

    @Test func nameSavedFromAnotherPathIsPickedUpFromDisk() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: settingsStore)
        let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore, persistence: persistence)

        _ = try await persistence.persist(notification: .settingsDidSave) {
            $0.mainAgentDisplayName = "하나"
            $0.mainAgentNameSetupCompleted = true
        }

        #expect(identity.displayName == "하나")
        #expect(!identity.needsNameSetup)
    }

    @Test func staleSettingsPanelDraftDoesNotRevertTheName() async throws {
        let root = try makeRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: settingsStore)
        let identity = PickyMainAgentIdentityStore(settingsStore: settingsStore, persistence: persistence)
        // The panel opened while the agent still had the default name.
        let panel = PickySettingsViewModel(store: settingsStore, persistence: persistence)

        try await identity.save(name: "루미")
        panel.settings.appearance = .light
        let panelSaved = await panel.saveDurably()

        #expect(panelSaved)
        let saved = try settingsStore.loadStrict()
        #expect(saved.appearance == .light)
        #expect(saved.mainAgentDisplayName == "루미")
        #expect(saved.mainAgentNameSetupCompleted)
        #expect(identity.displayName == "루미")
        #expect(panel.settings.mainAgentDisplayName == "루미")
    }

    @Test func inMemoryFallbackNeverWritesAndExposesTheGivenSettings() async throws {
        var settings = PickySettings.defaults(
            appSupportRoot: URL(fileURLWithPath: "/nonexistent/picky-identity-fallback"),
            seedDefaultWorkspace: false
        )
        settings.mainAgentDisplayName = "루미"
        settings.mainAgentNameSetupCompleted = true
        let identity = PickyMainAgentIdentityStore(initialSettings: settings)

        #expect(identity.displayName == "루미")
        #expect(!identity.needsNameSetup)
        #expect(!identity.canEdit)
        await #expect(throws: PickyMainAgentIdentityStore.SaveError.readOnly) {
            try await identity.save(name: "하나")
        }
        #expect(identity.displayName == "루미")
    }

    // MARK: - Daemon sync

    @Test func nothingIsSentWhileDisconnectedAndConnectionSendsOnlyTheLatestSavedName() async throws {
        let fixture = try await makeSyncFixture(connected: false)
        defer { fixture.cleanup() }

        try await fixture.identity.save(name: "하나")
        try await fixture.identity.save(name: "루미")
        #expect(fixture.sender.names.isEmpty)
        #expect(fixture.identity.syncState == .pending)

        fixture.identity.connectionChanged(isConnected: true)
        try await fixture.sender.waitForCalls(1)
        #expect(fixture.sender.names == ["루미"])
        fixture.sender.complete(0)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
    }

    @Test func daemonAcknowledgementMarksOnlyTheCurrentNameApplied() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }

        try await fixture.identity.save(name: "하나")
        try await fixture.sender.waitForCalls(1)
        #expect(fixture.identity.syncState == .pending)
        fixture.sender.complete(0)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
        #expect(fixture.sender.names == ["하나"])
    }

    @Test func lateAcknowledgementOfAnOlderNameDoesNotMarkTheNewerNameApplied() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }

        try await fixture.identity.save(name: "A")
        try await fixture.sender.waitForCalls(1)
        try await fixture.identity.save(name: "B")
        // B is durable immediately, but nothing was sent yet: A is still in flight.
        #expect(fixture.identity.displayName == "B")
        #expect(fixture.sender.names == ["A"])

        fixture.sender.complete(0)
        try await fixture.sender.waitForCalls(2)
        #expect(fixture.sender.names == ["A", "B"])
        #expect(fixture.identity.syncState == .pending)

        fixture.sender.complete(1)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
    }

    @Test func failureOfAnObsoleteNameIsNotReportedAndTheLatestNameIsSent() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }

        try await fixture.identity.save(name: "A")
        try await fixture.sender.waitForCalls(1)
        try await fixture.identity.save(name: "B")
        fixture.sender.complete(0, with: SyncTestError.rejected)
        try await fixture.sender.waitForCalls(2)

        #expect(fixture.identity.syncState == .pending)
        fixture.sender.complete(1)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
    }

    @Test func revertingToAnEarlierNameAfterAnUnconfirmedSendRequiresAFreshAcknowledgement() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }
        try await fixture.identity.save(name: "A")
        try await fixture.sender.waitForCalls(1)
        fixture.sender.complete(0)
        try await eventually("A synchronized") { fixture.identity.syncState == .synchronized }

        try await fixture.identity.save(name: "B")
        try await fixture.sender.waitForCalls(2)
        try await fixture.identity.save(name: "A")
        // B reached the daemon, but its ACK was lost. The earlier ACK for A
        // cannot prove that reverting to A has succeeded.
        fixture.sender.complete(1, with: SyncTestError.timedOut, appliedWithoutAcknowledgement: true)
        try await fixture.sender.waitForCalls(3)
        #expect(fixture.sender.runtimeName == "B")
        #expect(fixture.identity.syncState == .pending)
        #expect(fixture.sender.names == ["A", "B", "A"])

        fixture.sender.complete(2)
        try await eventually("A restored") { fixture.identity.syncState == .synchronized }
        #expect(fixture.sender.runtimeName == "A")
        #expect(try fixture.settingsStore.loadStrict().mainAgentDisplayName == "A")
    }

    @Test func rejectedNameKeepsTheSavedNameAndRetryResendsIt() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }

        try await fixture.identity.save(name: "루미")
        try await fixture.sender.waitForCalls(1)
        fixture.sender.complete(0, with: SyncTestError.rejected)
        try await eventually("failed") {
            if case .failed = fixture.identity.syncState { return true }
            return false
        }
        #expect(fixture.identity.displayName == "루미")
        #expect(try fixture.settingsStore.loadStrict().mainAgentDisplayName == "루미")

        fixture.identity.retrySync()
        try await fixture.sender.waitForCalls(2)
        #expect(fixture.sender.names == ["루미", "루미"])
        fixture.sender.complete(1)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
    }

    @Test func missedAcknowledgementIsResentWithoutReportingFailure() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }
        var reportedFailure = false
        let observer = fixture.identity.$syncState.sink { if case .failed = $0 { reportedFailure = true } }
        defer { observer.cancel() }
        let timedOut = PickyAgentClientRouterError.commandAcknowledgementTimedOut(commandId: "cmd")

        try await fixture.identity.save(name: "루미")
        try await fixture.sender.waitForCalls(1)
        fixture.sender.complete(0, with: timedOut)
        try await fixture.sender.waitForCalls(2)
        fixture.sender.complete(1, with: timedOut)
        try await fixture.sender.waitForCalls(3)
        fixture.sender.complete(2)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
        #expect(!reportedFailure)
        #expect(fixture.sender.names == ["루미", "루미", "루미"])
    }

    @Test func acknowledgementMissedOnEverySendIsReportedForManualRetry() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }
        let timedOut = PickyAgentClientRouterError.commandAcknowledgementTimedOut(commandId: "cmd")

        try await fixture.identity.save(name: "루미")
        for index in 0..<3 {
            try await fixture.sender.waitForCalls(index + 1)
            fixture.sender.complete(index, with: timedOut)
        }
        try await eventually("failed") {
            if case .failed = fixture.identity.syncState { return true }
            return false
        }
        #expect(fixture.sender.names.count == 3)
    }

    @Test func reconnectDuringASendWaitsForItToSettleThenResendsOnTheNewConnection() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }

        try await fixture.identity.save(name: "루미")
        try await fixture.sender.waitForCalls(1)
        fixture.identity.connectionChanged(isConnected: false)
        fixture.identity.connectionChanged(isConnected: true)
        await drainMainActor()
        // A command that is already queued cannot be retracted, so a second
        // one must not overlap it.
        #expect(fixture.sender.names == ["루미"])

        // The first connection's ACK must not settle the new connection.
        fixture.sender.complete(0)
        try await fixture.sender.waitForCalls(2)
        #expect(fixture.identity.syncState == .pending)

        fixture.sender.complete(1)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
        #expect(fixture.sender.names == ["루미", "루미"])
    }

    @Test func nameSavedWhileDisconnectedIsSentOnlyAfterTheOlderSendSettles() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }

        try await fixture.identity.save(name: "A")
        try await fixture.sender.waitForCalls(1)
        fixture.identity.connectionChanged(isConnected: false)
        try await fixture.identity.save(name: "B")
        fixture.identity.connectionChanged(isConnected: true)
        await drainMainActor()
        #expect(fixture.sender.events == ["send A"])

        fixture.sender.complete(0)
        try await fixture.sender.waitForCalls(2)
        #expect(fixture.sender.events == ["send A", "ack A", "send B"])
        #expect(fixture.identity.syncState == .pending)

        fixture.sender.complete(1)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
        // What the daemon ends up holding is the newest name, never "A".
        #expect(fixture.sender.runtimeName == "B")
    }

    @Test func lateFailureFromAPreviousConnectionDoesNotMarkTheNewConnectionFailed() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }

        try await fixture.identity.save(name: "루미")
        try await fixture.sender.waitForCalls(1)
        fixture.identity.connectionChanged(isConnected: false)
        fixture.identity.connectionChanged(isConnected: true)
        fixture.sender.complete(0, with: SyncTestError.rejected)

        // Instead of reporting the old failure, the name is sent again.
        try await fixture.sender.waitForCalls(2)
        #expect(fixture.identity.syncState == .pending)
        fixture.sender.complete(1)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
    }

    @Test func failureSettlingWhileDisconnectedIsNotReportedAndReconnectResends() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }

        try await fixture.identity.save(name: "루미")
        try await fixture.sender.waitForCalls(1)
        fixture.identity.connectionChanged(isConnected: false)
        fixture.sender.complete(0, with: SyncTestError.rejected)
        await drainMainActor()
        #expect(fixture.identity.syncState == .pending)

        fixture.identity.connectionChanged(isConnected: true)
        try await fixture.sender.waitForCalls(2)
        fixture.sender.complete(1)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }
        #expect(fixture.sender.runtimeName == "루미")
    }

    @Test func unrelatedSettingsSavesDoNotResendAnAcknowledgedName() async throws {
        let fixture = try await makeSyncFixture(connected: true)
        defer { fixture.cleanup() }
        try await fixture.identity.save(name: "루미")
        try await fixture.sender.waitForCalls(1)
        fixture.sender.complete(0)
        try await eventually("synchronized") { fixture.identity.syncState == .synchronized }

        _ = try await fixture.persistence.persist(notification: .settingsDidSave) { $0.appearance = .light }
        await drainMainActor()

        #expect(fixture.sender.names == ["루미"])
        #expect(fixture.identity.syncState == .synchronized)
    }

    @Test func concurrentSavesAreAppliedInAdmissionOrderToFileAndDaemon() async throws {
        let root = try makeRoot()
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let gate = PickySettingsTransactionGate()
        let persistence = PickySettingsPersistenceCoordinator(store: settingsStore, transactionObserver: { gate.observe() })
        let sender = ScriptedSender()
        let identity = PickyMainAgentIdentityStore(
            settingsStore: settingsStore,
            persistence: persistence,
            sendName: { await sender.send($0) }
        )
        defer {
            identity.connectionChanged(isConnected: false)
            sender.releaseAll()
            gate.releaseOne()
            gate.releaseOne()
            try? FileManager.default.removeItem(at: root)
        }
        identity.connectionChanged(isConnected: true)

        let first = Task { try await identity.save(name: "A") }
        try await gate.waitUntilStarted(1)
        let second = Task { try await identity.save(name: "B") }
        await drainMainActor()
        #expect(identity.displayName == "Picky")

        gate.releaseOne()
        gate.releaseOne()
        try await first.value
        try await second.value

        #expect(try settingsStore.loadStrict().mainAgentDisplayName == "B")
        #expect(identity.displayName == "B")
        // Depending on timing the daemon sees "A" then "B", or only "B". Either
        // way it must end up holding "B", never settling on "A".
        try await eventually("daemon acknowledged B") {
            sender.completeAllPending()
            return identity.syncState == .synchronized && sender.runtimeName == "B"
        }
    }

    // MARK: - Helpers

    @MainActor
    private struct SyncFixture {
        let root: URL
        let settingsStore: PickySettingsStore
        let persistence: PickySettingsPersistenceCoordinator
        let sender: ScriptedSender
        let identity: PickyMainAgentIdentityStore

        /// Drops the connection first so a send released here is ignored, then
        /// releases every send still waiting for its ACK.
        func cleanup() {
            identity.connectionChanged(isConnected: false)
            sender.releaseAll()
            try? FileManager.default.removeItem(at: root)
        }
    }

    /// A connected fixture starts after the very first synchronization: the
    /// default name was already acknowledged and the sender's record is empty,
    /// so each test sees only the sends it causes.
    private func makeSyncFixture(connected: Bool) async throws -> SyncFixture {
        let root = try makeRoot()
        let settingsStore = PickySettingsStore(appSupportRoot: root)
        let persistence = PickySettingsPersistenceCoordinator(store: settingsStore)
        let sender = ScriptedSender()
        let identity = PickyMainAgentIdentityStore(
            settingsStore: settingsStore,
            persistence: persistence,
            sendName: { await sender.send($0) }
        )
        let fixture = SyncFixture(root: root, settingsStore: settingsStore, persistence: persistence, sender: sender, identity: identity)
        if connected {
            identity.connectionChanged(isConnected: true)
            try await sender.waitForCalls(1)
            #expect(sender.names == [PickyMainAgentNamePolicy.defaultName])
            sender.complete(0)
            try await eventually("initial synchronization") { identity.syncState == .synchronized }
            sender.resetRecording()
        }
        return fixture
    }

    private func makeRoot() throws -> URL {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-identity-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    /// Writes a settings file built from real defaults, then lets the test
    /// remove or override raw keys, as an older or hand-edited file would.
    private func writeSettingsJSON(
        _ store: PickySettingsStore,
        removing keys: [String] = [],
        mutate: (inout [String: Any]) -> Void = { _ in }
    ) throws {
        let root = store.url.deletingLastPathComponent().deletingLastPathComponent()
        let defaults = PickySettings.defaults(appSupportRoot: root)
        let data = try JSONEncoder().encode(defaults)
        var object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        keys.forEach { object.removeValue(forKey: $0) }
        mutate(&object)
        try FileManager.default.createDirectory(at: store.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys]).write(to: store.url)
    }

    private func eventually(_ what: String, _ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while !condition() {
            guard ContinuousClock.now < deadline else { throw TimedOut(what: what) }
            try await Task.sleep(for: .milliseconds(2))
        }
    }

    /// Lets already-resumed main-actor work run. Only for asserting that
    /// something did NOT happen; positive outcomes wait on an observable event.
    private func drainMainActor() async {
        for _ in 0..<30 { await Task.yield() }
    }
}

private enum SyncTestError: Error { case rejected, timedOut }

private struct TimedOut: Error, CustomStringConvertible {
    let what: String
    var description: String { "timed out waiting for \(what)" }
}

/// Fake daemon ACK boundary. Each send stays pending until the test settles
/// it, exactly once. A command may be applied even when its ACK is lost;
/// `runtimeName` records that external effect independently of the ACK.
@MainActor
private final class ScriptedSender {
    private var calls: [String] = []
    private var firstRecordedCall = 0
    private var pending: [Int: CheckedContinuation<Error?, Never>] = [:]
    private(set) var runtimeName: String?
    private(set) var events: [String] = []

    /// Names sent since the last `resetRecording()`.
    var names: [String] { Array(calls[firstRecordedCall...]) }

    func send(_ name: String) async -> Error? {
        let id = calls.count
        calls.append(name)
        events.append("send \(name)")
        return await withCheckedContinuation { pending[id] = $0 }
    }

    /// Settles the `index`th recorded send (counted from the last reset).
    func complete(_ index: Int, with error: Error? = nil, appliedWithoutAcknowledgement: Bool = false) {
        let id = firstRecordedCall + index
        guard let continuation = pending.removeValue(forKey: id) else {
            Issue.record("send #\(index) is not waiting for an acknowledgement")
            return
        }
        if error == nil || appliedWithoutAcknowledgement { runtimeName = calls[id] }
        if error == nil {
            events.append("ack \(calls[id])")
        } else {
            events.append("fail \(calls[id])")
        }
        continuation.resume(returning: error)
    }

    func completeAllPending() {
        for id in pending.keys.sorted() { complete(id - firstRecordedCall) }
    }

    /// Cleanup only: resumes every waiter without touching the recorded state.
    func releaseAll() {
        let waiting = pending
        pending.removeAll()
        waiting.values.forEach { $0.resume(returning: SyncTestError.rejected) }
    }

    func resetRecording() {
        firstRecordedCall = calls.count
        events.removeAll()
    }

    func waitForCalls(_ count: Int) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while names.count < count {
            guard ContinuousClock.now < deadline else { throw TimedOut(what: "daemon send #\(count)") }
            try await Task.sleep(for: .milliseconds(2))
        }
    }
}

private final class TransactionCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.withLock { count } }
    func increment() { lock.withLock { count += 1 } }
}
