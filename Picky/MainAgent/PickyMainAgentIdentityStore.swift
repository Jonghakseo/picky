//
//  PickyMainAgentIdentityStore.swift
//  Picky
//
//  Owns the user-chosen display name of the always-on main agent. One
//  instance per app. Picky is the product name; this store only carries the
//  name the user gives the main agent.
//
//  Two separate facts are tracked and never conflated:
//  - Durable: the name and "naming finished" flag in settings.json. Only this
//    is published as `displayName`; a draft or an unsaved edit never is.
//  - Applied: whether picky-agentd acknowledged the same name on the current
//    connection (`syncState`). An ACK means the daemon holds the value for its
//    next run, not that the model has said it.
//
//  The primary daemon also stores the name as a core setting
//  (docs/multi-platform-plan.md section 5.3): `PickyCoreSettingsMirror` sends
//  a saved name there, and a name the daemon reports comes back through the
//  mirrored settings file like any other save.
//
//  File writes go through `PickySettingsPersistenceCoordinator` (FIFO, strict
//  load, atomic write). This store never writes the file itself.
//

import Combine
import Foundation

@MainActor
final class PickyMainAgentIdentityStore: ObservableObject {
    enum SyncState: Equatable {
        /// Saved, but the daemon has not acknowledged the current name yet
        /// (not connected, or a send is in flight).
        case pending
        /// The daemon acknowledged the current durable name on this connection.
        case synchronized
        /// The daemon rejected the name, or did not acknowledge any of
        /// `maxUnacknowledgedSends` sends in time.
        case failed(String)
    }

    enum SaveError: Error, Equatable, LocalizedError {
        /// settings.json exists but could not be read. It is never overwritten.
        case unavailable
        /// This instance has no writable settings (in-memory fallback).
        case readOnly

        var errorDescription: String? {
            switch self {
            case .unavailable: L10n.t("mainAgent.name.loadFailed")
            case .readOnly: L10n.t("mainAgent.name.saveFailed")
            }
        }
    }

    /// Sends the name to the primary daemon and waits for its strict ACK.
    /// Returns nil on acknowledgement, or the failure.
    typealias SendName = @MainActor (String) async -> Error?

    @Published private(set) var displayName: String
    @Published private(set) var setupCompleted: Bool
    @Published private(set) var loadError: String?
    @Published private(set) var syncState: SyncState = .pending

    /// True only when settings were read successfully and the user has not
    /// finished naming. An unreadable file is never treated as a fresh install.
    var needsNameSetup: Bool { loadError == nil && !setupCompleted }
    /// Editing is allowed only against a readable, writable settings file.
    var canEdit: Bool { settingsStore != nil && loadError == nil }

    private let settingsStore: PickySettingsStore?
    private let persistence: PickySettingsPersistenceCoordinator?
    private let sendName: SendName?
    private var settingsObserver: AnyCancellable?

    private var isConnected = false
    /// Bumped on every connection event so an ACK that belongs to a previous
    /// connection can never mark the current one applied.
    private var connectionGeneration: UInt64 = 0
    /// What the daemon last acknowledged, and on which connection.
    private var acknowledged: (name: String, generation: UInt64)?
    /// Identifies the one live sync run. Reconnection does not abandon an
    /// in-flight send: cancellation cannot retract an already queued command.
    private var syncRunID: UInt64 = 0
    private var syncTask: Task<Void, Never>?
    /// A missed ACK is resent this many times before the failure is shown.
    /// Right after launch the ACK waits behind the session bootstrap (14 s
    /// measured on 2026-11-27), and resending the same name is harmless.
    private static let maxUnacknowledgedSends = 3

    init(
        settingsStore: PickySettingsStore,
        persistence: PickySettingsPersistenceCoordinator? = nil,
        sendName: SendName? = nil
    ) {
        self.settingsStore = settingsStore
        self.persistence = persistence ?? .shared(for: settingsStore)
        self.sendName = sendName
        self.displayName = PickyMainAgentNamePolicy.defaultName
        // Until a read succeeds nothing is known; an unreadable file must not
        // look like "needs naming".
        self.setupCompleted = true
        reload()
        settingsObserver = NotificationCenter.default.publisher(for: .pickySettingsDidSave)
            .sink { [weak self] _ in
                // Posted on the main actor by the persistence coordinator.
                // Rereading disk (not a captured completion snapshot) means a
                // late completion can never overwrite a newer name.
                if Thread.isMainThread {
                    MainActor.assumeIsolated { self?.reload() }
                } else {
                    DispatchQueue.main.async { MainActor.assumeIsolated { self?.reload() } }
                }
            }
    }

    /// Read-only, in-memory identity for callers that have no settings file
    /// (previews, render fixtures, default arguments). It never observes or
    /// writes the user's real settings.
    init(initialSettings: PickySettings) {
        self.settingsStore = nil
        self.persistence = nil
        self.sendName = nil
        self.displayName = PickyMainAgentNamePolicy.displayName(initialSettings.mainAgentDisplayName)
        self.setupCompleted = initialSettings.mainAgentNameSetupCompleted
    }

    // MARK: - Durable state

    /// Rereads settings.json strictly. On failure the last readable name stays
    /// visible, editing is disabled, and the file is left untouched.
    func reload() {
        guard let settingsStore else { return }
        do {
            apply(try settingsStore.loadStrict())
        } catch {
            let message = error.localizedDescription
            if loadError != message { loadError = message }
        }
    }

    /// Saves a validated name and marks naming finished in one FIFO
    /// transaction. Throws `PickyMainAgentNamePolicy.ValidationError` for bad
    /// input, `SaveError` when editing is unavailable, or the persistence
    /// error. Nothing is published until the write is durable.
    func save(name: String) async throws {
        let normalized = try PickyMainAgentNamePolicy.normalize(name)
        guard let persistence else { throw SaveError.readOnly }
        if loadError != nil {
            reload()
            guard loadError == nil else { throw SaveError.unavailable }
        }
        // Same name needs no write, unless it completes onboarding.
        if normalized == displayName, setupCompleted { return }
        _ = try await persistence.persist(notification: .settingsDidSave) { settings in
            settings.mainAgentDisplayName = normalized
            settings.mainAgentNameSetupCompleted = true
        }
        // The notification already reread disk; this covers a coordinator
        // whose notification observer ran before this store existed.
        reload()
    }

    private func apply(_ settings: PickySettings) {
        let name = PickyMainAgentNamePolicy.displayName(settings.mainAgentDisplayName)
        if loadError != nil { loadError = nil }
        if setupCompleted != settings.mainAgentNameSetupCompleted {
            setupCompleted = settings.mainAgentNameSetupCompleted
        }
        guard displayName != name else { return }
        displayName = name
        syncState = .pending
        startSyncIfNeeded()
    }

    // MARK: - Daemon sync

    /// Called when the primary daemon connects (true) or drops (false).
    /// Every call starts a new generation; the latest durable name is resent
    /// after a reconnect, never a cached older one.
    func connectionChanged(isConnected connected: Bool) {
        isConnected = connected
        connectionGeneration &+= 1
        // Keep the single-flight barrier until the strict ACK sender settles.
        // Otherwise an old queued send could land after a new connection's name.
        syncState = .pending
        if connected { startSyncIfNeeded() }
    }

    /// Resends the current name after a failure. No-op while a send is
    /// running or when the daemon is not connected.
    func retrySync() {
        guard case .failed = syncState else { return }
        syncState = .pending
        startSyncIfNeeded()
    }

    private func startSyncIfNeeded() {
        guard isConnected, sendName != nil, syncTask == nil else { return }
        if let acknowledged, acknowledged.name == displayName, acknowledged.generation == connectionGeneration {
            if syncState != .synchronized { syncState = .synchronized }
            return
        }
        syncRunID &+= 1
        let runID = syncRunID
        syncTask = Task { [weak self] in
            await self?.runSync(runID)
        }
    }

    /// One in-flight send at a time. If the durable name changes while a send
    /// is outstanding, the next send waits for that ACK and carries the latest
    /// name, so intermediate names may be skipped but order is preserved.
    private func runSync(_ runID: UInt64) async {
        var unacknowledgedSends = 0
        while syncRunID == runID, isConnected, let sendName {
            let name = displayName
            let generation = connectionGeneration
            if let acknowledged, acknowledged.name == name, acknowledged.generation == generation {
                syncState = .synchronized
                break
            }
            // A failed ACK may still mean the daemon applied this command.
            // Any earlier ACK is no longer proof, including an A → B → A edit.
            acknowledged = nil
            let failure = await sendName(name)
            guard syncRunID == runID else { return }
            // The old command has settled, but its ACK says nothing about the
            // current connection. Only now may the latest name be sent again.
            guard generation == connectionGeneration else {
                if isConnected { continue }
                break
            }
            guard isConnected else { break }
            if let failure {
                if displayName != name { continue }
                if case PickyAgentClientRouterError.commandAcknowledgementTimedOut = failure {
                    unacknowledgedSends += 1
                    if unacknowledgedSends < Self.maxUnacknowledgedSends { continue }
                }
                syncState = .failed(failure.localizedDescription)
                break
            }
            acknowledged = (name, generation)
            if displayName == name {
                syncState = .synchronized
                break
            }
            // A newer name was saved during the send; the loop sends it.
            syncState = .pending
        }
        if syncRunID == runID { syncTask = nil }
    }
}
