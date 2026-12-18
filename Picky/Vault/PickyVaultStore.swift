//
//  PickyVaultStore.swift
//  Picky
//
//  The app's side of Vault (인증 정보). The Host keeps the items, the rules, the remembered permissions, and the use log
//  (docs/vault-implementation.md): the app draws the snapshot the Host sends and sends the user's changes as commands. The values
//  (a token, a login's password, an OTP seed) are the app's alone. They live in the Keychain, and the Host asks for one
//  (`vaultValueRequested`) each time it uses it, which this store answers from the Keychain (for an OTP seed, with the code it
//  makes now, never the seed). A value is never cached, logged, or kept in an event.
//
//  Like the inbox and the meetings, the store reads the Vault events from the agent client itself, and the app owns one
//  instance for the Hub page and the corner card of a waiting use.
//

import Combine
import Foundation

nonisolated enum PickyVaultStoreError: Error, Equatable, Sendable {
    /// The Host refused the command; `code` is its error code (`vaultNameTaken`, ...).
    case refused(code: String, message: String)
    case notSent(String)
    case disconnected
    case timedOut
    /// The Host answered, but without the part of the result the command is for.
    case malformedResult
    /// There was no value to save.
    case emptyValue
    /// The Keychain refused to save, or to read, the value.
    case keychain
}

@MainActor
final class PickyVaultStore: ObservableObject {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    struct Environment {
        /// Sends one command over the connection to the Host.
        var send: (PickyCommandEnvelope) async throws -> Void
        var log: (String) -> Void
        var values: any PickyVaultValueStoring
        /// How long a command waits for the Host's answer.
        var commandTimeout: Duration = .seconds(20)
        /// How long after the app answered an agent's OTP registration its seed waits for the Host's list to show the OTP. The Host
        /// publishes the list the moment it attaches the OTP, so a list this long after the answer without one means the Host did
        /// not attach it (the turn stopped, the Pickle was deleted), and the seed is nobody's.
        var otpEnrollGrace: Duration = .seconds(10)

        /// Sends nothing and keeps values in memory: for a Hub that has no connection (unit tests, renders).
        static let inert = Environment(send: { _ in }, log: { _ in }, values: PickyVaultInMemoryValueStore())
    }

    /// The Host's items, in the order it sent. Includes kinds this build cannot show; use `visibleItems`.
    @Published private(set) var items: [PickyVaultItem] = []
    @Published private(set) var grants: [PickyVaultGrant] = []
    /// The uses that wait out their seconds, oldest first.
    @Published private(set) var notices: [PickyVaultNotice] = []
    /// True once the Host's list has arrived on this connection, so an empty `items` can be told from "not loaded yet".
    @Published private(set) var hasSnapshot = false
    /// True while the app is connected to the Host.
    @Published private(set) var isConnected = false
    /// What the corner card of a waiting use shows: absent while the user has not answered it.
    @Published private(set) var noticeResolutions: [String: PickyVaultNoticeResolution] = [:]
    /// The items of the Host's list whose value (the token, or a login's password) this Mac does not hold (the item was added from
    /// another Mac, or the Keychain lost it).
    @Published private(set) var itemsWithoutValue: Set<String> = []
    /// The logins that have an OTP on the Host's list whose seed this Mac does not hold.
    @Published private(set) var itemsWithoutOtp: Set<String> = []

    private let environment: Environment
    private var lastRevision = -1
    /// Counts connections: an answer or a verdict that belongs to an earlier one is not acted on.
    private var connectionGeneration = 0
    /// Where an add stands from the moment its value is written until the Host's list shows it. The value of such an item has no
    /// item in the list yet, so the cleanup of values the Host does not know must leave it alone.
    private var unconfirmedAdds: [String: AddState] = [:]
    /// The same for an OTP seed written before the Host's list shows the item's `otp` (a registration from the Hub, or one an agent
    /// asked for): the cleanup of seeds whose item has no OTP must leave it alone.
    private var unconfirmedOtps: [String: AddState] = [:]
    /// When a seed an agent's registration wrote (state `.succeeded`) stops being given the benefit of the doubt: the Host's answer
    /// to the app's reply is a list that shows the OTP, and one that does not, after this, settles the seed as nobody's.
    private var otpAnswerDeadlines: [String: ContinuousClock.Instant] = [:]
    private var maintenanceTail: Task<Void, Never> = Task { @MainActor in }
    private var valueCheckSequence = 0
    /// Whether a value check has started the move of the values kept the way of before (once in the app's life).
    private var legacyValuesMoved = false
    private var answers: [String: Task<Void, Never>] = [:]
    private var pending: [String: PendingCommand] = [:]
    /// The last command handed to the connection: commands go out one after the other, in the order they were made.
    private var sendTail: Task<Void, Never> = Task { @MainActor in }
    private var observation: Task<Void, Never>?

    private enum AddState: Equatable {
        /// The Host has been (or is about to be) asked and has not answered.
        case inFlight
        /// The Host took the item; its list has not shown it yet.
        case succeeded
        /// No answer came (no reply in time, or the connection ended). `generation` is the connection the add was sent on: the
        /// first list of a later connection settles it, because everything the Host did is in that list.
        case unknown(generation: Int)
    }

    private struct PendingCommand {
        let continuation: CheckedContinuation<PickyVaultCommandResult, Error>
        let timeout: Task<Void, Never>
    }

    init(environment: Environment) {
        self.environment = environment
    }

    /// A store that sends through `client` and follows its events. Subscribe before the connection starts: the Host sends
    /// the first snapshot as soon as the app registers.
    convenience init(client: any PickyAgentClient, log: @escaping (String) -> Void, values: any PickyVaultValueStoring) {
        self.init(environment: .init(send: { [client] in try await client.send($0) }, log: log, values: values))
        let events = client.events
        observation = Task { @MainActor [weak self] in
            for await event in events {
                guard let self else { return }
                switch event {
                case .connected: self.connectionStarted()
                case .disconnected: self.connectionLost()
                case .protocolEvent(let envelope):
                    switch envelope.event {
                    case .vault(let vault): self.apply(vault)
                    case .error(let error): _ = self.handleError(commandID: error.commandId, code: error.code, message: error.message)
                    default: break
                    }
                case .sessionProjectionBootstrapCompletion, .recoverableError: break
                }
            }
        }
    }

    // MARK: - Derived

    /// The items this build can show and manage.
    var visibleItems: [PickyVaultItem] { items.filter { $0.kind != .unknown } }

    func item(id: String) -> PickyVaultItem? { items.first { $0.id == id } }

    func grants(for itemID: String) -> [PickyVaultGrant] { grants.filter { $0.itemId == itemID } }

    // MARK: - Host connection and events

    func connectionStarted() {
        reset()
        isConnected = true
    }

    func connectionLost() {
        reset()
        isConnected = false
    }

    /// Nothing the Host said before the connection ended is still true, and no command sent on it will be answered.
    private func reset() {
        connectionGeneration += 1
        failAllPending(.disconnected)
        items = []
        grants = []
        notices = []
        noticeResolutions = [:]
        itemsWithoutValue = []
        itemsWithoutOtp = []
        hasSnapshot = false
        lastRevision = -1
        // An item the Host took stays in its list; the first list of the next connection is the one to trust.
        unconfirmedAdds = unconfirmedAdds.filter { $0.value != .succeeded }
        unconfirmedOtps = unconfirmedOtps.filter { $0.value != .succeeded }
        otpAnswerDeadlines = [:]
    }

    func apply(_ event: PickyVaultEvent) {
        switch event {
        case .snapshot(let snapshot): apply(snapshot)
        case .commandResult(let result): resolve(result.commandId, with: .success(result))
        case .valueRequested(let request): answer(request)
        case .otpEnrollRequested(let request): enroll(request)
        case .valueStoreRequested(let request): keep(request)
        }
    }

    func apply(_ snapshot: PickyVaultSnapshot) {
        guard snapshot.revision >= lastRevision else { return }
        lastRevision = snapshot.revision
        let isFirstOfConnection = !hasSnapshot
        // An item the list had and has no more was removed on the Host: by this app, whose answer follows this list and deletes the
        // values as well (deleting twice is harmless), or without it (`picky vault-remove`), when nothing else would.
        let listed = Set(snapshot.items.map(\.id))
        let lostItems = !isFirstOfConnection && items.contains { !listed.contains($0.id) }
        items = snapshot.items
        grants = snapshot.grants
        notices = snapshot.notices.sorted { $0.firesAt < $1.firesAt }
        let waiting = Set(notices.map(\.id))
        if noticeResolutions.keys.contains(where: { !waiting.contains($0) }) {
            noticeResolutions = noticeResolutions.filter { waiting.contains($0.key) }
        }
        hasSnapshot = true
        settleUnconfirmedAdds()
        settleUnconfirmedOtps()
        // Values the Host has no item for are left over from a removal that did not finish, or belong to an item removed without
        // this app: the first list of a connection, and a list an item just left, are when to look for them.
        scheduleValueCheck(deletesUnknown: isFirstOfConnection || lostItems)
    }

    /// An `error` answered one of the Vault commands. Returns true when it was one of ours, so nothing else reacts to it.
    func handleError(commandID: String?, code: String, message: String) -> Bool {
        guard PickyVaultCommandID.owns(commandID), let commandID else { return false }
        environment.log("vault command refused code=\(code) command=\(commandID)")
        resolve(commandID, with: .failure(PickyVaultStoreError.refused(code: code, message: message)))
        return true
    }

    // MARK: - Items

    /// Adds a token or a login (`input.kind`; the value is the token, or the password). The value goes to the Keychain first, because the Host asks for it the moment it can use the item. The value
    /// is deleted again only when the Host did not take the item: when the Host refused, or never got the command. With no answer
    /// at all (no reply in time, the connection ended) the Host may have the item, so the value stays until the Host's list says
    /// which it is.
    func createItem(_ input: PickyVaultNewItem, value: String) async throws {
        // A token is pasted, so stray space and line breaks around it are dropped; a password is kept as typed.
        let value = input.kind == .login ? value : value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { throw PickyVaultStoreError.emptyValue }
        let itemID = UUID().uuidString.lowercased()
        let generation = connectionGeneration
        unconfirmedAdds[itemID] = .inFlight
        do {
            try await writeOffMain(value, itemID: itemID, slot: input.primarySlot)
        } catch {
            unconfirmedAdds[itemID] = nil
            environment.log("vault value not saved item=\(itemID) error=\(Self.describe(error))")
            throw PickyVaultStoreError.keychain
        }
        do {
            _ = try await perform(.createVaultItem(input.draft(id: itemID)))
        } catch {
            switch error as? PickyVaultStoreError {
            case .refused?, .notSent?:
                unconfirmedAdds[itemID] = nil
                await deleteValues([itemID], because: "the add was not taken")
            default:
                environment.log("vault add has no answer item=\(itemID)")
                unconfirmedAdds[itemID] = .unknown(generation: generation)
                settleUnconfirmedAdds()
            }
            throw error
        }
        unconfirmedAdds[itemID] = items.contains { $0.id == itemID } ? nil : .succeeded
    }

    /// Changes an item. The list shows the change at once; the Host's answer, or its next snapshot, settles it, and a
    /// refusal puts the old item back before the error is thrown.
    func update(_ itemID: String, patch: PickyVaultItemPatch) async throws {
        let previous = item(id: itemID)
        if let index = items.firstIndex(where: { $0.id == itemID }) {
            items[index] = items[index].applying(patch)
        }
        do {
            let result = try await perform(.updateVaultItem(itemID, patch: patch))
            if let updated = result.item, let index = items.firstIndex(where: { $0.id == itemID }) { items[index] = updated }
        } catch {
            if let previous, let index = items.firstIndex(where: { $0.id == itemID }) { items[index] = previous }
            throw error
        }
    }

    /// What `updateItems` did.
    struct UpdateOutcome: Equatable, Sendable {
        /// Items the Host has that now read as the change says.
        var updated = 0
        /// Items it was asked to change and did not (the Host refused, the connection ended, or no answer came).
        var failed = 0
    }

    /// Makes one change of the shared settings to many items (the list's "bulk edit"), 500 at a time. The ids are the ones the user
    /// confirmed; an item removed since is skipped by the Host and is not a failure. A batch that was refused or got no answer stops
    /// the rest, and what the earlier batches changed stays.
    func updateItems(_ itemIDs: [String], patch: PickyVaultItemPatch) async -> UpdateOutcome {
        var outcome = UpdateOutcome()
        let generation = connectionGeneration
        var start = 0
        while start < itemIDs.count {
            let batch = Array(itemIDs[start..<min(start + Self.hostBatchLimit, itemIDs.count)])
            if Task.isCancelled || connectionGeneration != generation {
                outcome.failed += itemIDs.count - start
                break
            }
            do {
                let result = try await perform(.updateVaultItems(batch, patch: patch))
                guard let updated = result.updated else { throw PickyVaultStoreError.malformedResult }
                let changed = Set(updated)
                outcome.updated += changed.count
                // The Host's snapshot follows; until it does the list shows what the answer says.
                items = items.map { changed.contains($0.id) ? $0.applying(patch) : $0 }
            } catch {
                environment.log("vault items not changed count=\(batch.count) error=\(Self.describe(error))")
                outcome.failed += itemIDs.count - start
                break
            }
            start += batch.count
        }
        return outcome
    }

    /// Removes an item on the Host, then its value from the Keychain.
    func removeItem(_ itemID: String) async throws {
        _ = try await perform(.removeVaultItem(itemID))
        items.removeAll { $0.id == itemID }
        grants.removeAll { $0.itemId == itemID }
        itemsWithoutValue.remove(itemID)
        itemsWithoutOtp.remove(itemID)
        await deleteValues([itemID], because: "the item was removed")
        // A value that could not be deleted now is no longer an item's: the same pass that runs on a new connection takes it.
        scheduleValueCheck(deletesUnknown: true)
    }

    /// What `removeDisabledItems` left undone.
    struct RemoveOutcome: Equatable, Sendable {
        /// Items the Host removed.
        var removed = 0
        /// Items it was asked to remove, or still had to be, and did not (the Host refused, the connection ended, or no answer came).
        var failed = 0
    }

    /// Removes the turned-off items that came from `source` (the group's "remove N" in the list), 500 at a time, then their values
    /// from the Keychain. Which items go is decided when each batch is sent, from the list as it is then: an item the user turned on
    /// while the confirmation was open is not removed. An id the Host no longer has is not a failure. A batch that was refused or got
    /// no answer stops the rest; a value whose removal is unknown stays for the cleanup of the next connection's first list.
    func removeDisabledItems(from source: PickyVaultSource) async -> RemoveOutcome {
        var outcome = RemoveOutcome()
        var attempted: Set<String> = []
        let generation = connectionGeneration
        while true {
            let batch = visibleItems
                .filter { !$0.enabled && $0.source == source && !attempted.contains($0.id) }
                .prefix(Self.hostBatchLimit).map(\.id)
            guard !batch.isEmpty else { break }
            attempted.formUnion(batch)
            if Task.isCancelled || connectionGeneration != generation {
                outcome.failed += batch.count + remainingDisabledCount(from: source, excluding: attempted)
                break
            }
            do {
                let result = try await perform(.removeVaultItems(batch))
                guard let removed = result.removed else { throw PickyVaultStoreError.malformedResult }
                let gone = Set(removed)
                outcome.removed += gone.count
                items.removeAll { gone.contains($0.id) }
                grants.removeAll { gone.contains($0.itemId) }
                itemsWithoutValue.subtract(gone)
                itemsWithoutOtp.subtract(gone)
                await deleteValues(gone, because: "the items were removed")
            } catch {
                environment.log("vault items not removed count=\(batch.count) error=\(Self.describe(error))")
                outcome.failed += batch.count + remainingDisabledCount(from: source, excluding: attempted)
                break
            }
        }
        scheduleValueCheck(deletesUnknown: true)
        return outcome
    }

    private func remainingDisabledCount(from source: PickyVaultSource, excluding attempted: Set<String>) -> Int {
        visibleItems.filter { !$0.enabled && $0.source == source && !attempted.contains($0.id) }.count
    }

    /// Replaces an item's value (the token, or a login's password). Only the Keychain changes: the Host asks for the value again at
    /// the next use. A password is kept as typed: a space at its end may be part of it.
    func replaceValue(of itemID: String, with value: String) async throws {
        let slot = primarySlot(of: itemID)
        let value = slot == .token ? value.trimmingCharacters(in: .whitespacesAndNewlines) : value
        guard !value.isEmpty else { throw PickyVaultStoreError.emptyValue }
        do {
            try await writeOffMain(value, itemID: itemID, slot: slot)
        } catch {
            environment.log("vault value not replaced item=\(itemID) error=\(Self.describe(error))")
            throw PickyVaultStoreError.keychain
        }
        itemsWithoutValue.remove(itemID)
        // A check that was reading the Keychain before this write must not put the item back.
        scheduleValueCheck(deletesUnknown: false)
    }

    // MARK: - Import (docs/vault-implementation.md 11)

    /// How many items the Host takes in one `createVaultItems`, `removeVaultItems`, or `updateVaultItems` (`VAULT_LIMITS.itemsBatchMax`).
    nonisolated static let hostBatchLimit = 500

    /// Sorts the logins a source gave against the Host's list: new, to update, unchanged, or not keepable. Whether a kept login has the
    /// same password is answered from one Keychain read of all the kept passwords, off the main actor; nothing it reads is returned.
    /// A password the store cannot give in that read (kept the way of before, where each read may ask the user) counts as different:
    /// the import then writes it, which asks nothing.
    func importPlan(for candidates: [PickyVaultImportCandidate]) async -> PickyVaultImportPlan {
        let existing = visibleItems
        let values = environment.values
        let logins = existing.filter { $0.kind == .login }.map(\.id)
        return await Task.detached {
            let held = (try? values.readMany(itemIDs: logins, slot: .password)) ?? [:]
            return PickyVaultImportPlan.make(candidates: candidates, existing: existing) { item, password in
                held[item.id] == password
            }
        }.value
    }

    /// Carries out a plan: new logins in batches of 500, then the updates.
    ///
    /// A new login's password goes to the Keychain first (a batch at a time, off the main actor), then the Host is sent the batch in
    /// one `createVaultItems`; what the Host rejects, and a whole batch the Host refused, loses its Keychain value again. Every new
    /// id is marked as an add in flight before the first write, so the cleanup of values the Host has no item for (which runs on a
    /// connection's first list) cannot take one while the import is under way. A batch with no answer (the connection ended) keeps
    /// its values until a later list settles it, as a single add does. An update changes only the Keychain value of an item that is
    /// still listed; the Host is not told, because the settings stay as they are.
    ///
    /// Cancelling the task (the dialog closed) stops before the next batch: what the Host made stays, and a value written for a
    /// batch that was never sent is deleted by the next cleanup. `progress` gets the number of logins done and the total.
    ///
    /// `source` is where the logins came from; every new item carries it (11.7). An update leaves the item's own source alone.
    /// `settings` is who may use each new login and what happens before a use (12); an update leaves the item's own settings alone.
    func importLogins(
        _ plan: PickyVaultImportPlan, source: PickyVaultSource? = nil, settings: PickyVaultImportSettings = PickyVaultImportSettings(),
        progress: @MainActor (Int, Int) -> Void = { _, _ in }
    ) async -> PickyVaultImportOutcome {
        var outcome = PickyVaultImportOutcome()
        let total = plan.new.count + plan.updates.count
        var done = 0
        let values = environment.values
        let generation = connectionGeneration
        progress(0, total)

        let ids = plan.new.map { _ in UUID().uuidString.lowercased() }
        for id in ids { unconfirmedAdds[id] = .inFlight }
        var start = 0
        while start < plan.new.count {
            let end = min(start + Self.hostBatchLimit, plan.new.count)
            if Task.isCancelled || connectionGeneration != generation {
                // Nothing of the rest was written; the marks only have to go.
                for id in ids[start...] { unconfirmedAdds[id] = nil }
                outcome.failed += plan.new.count - start
                done += plan.new.count - start
                break
            }
            let batch = (start..<end).map { (id: ids[$0], login: plan.new[$0]) }
            start = end
            // One write for the batch: the Keychain keeps every value in one item.
            let passwords = Dictionary(batch.map { (PickyVaultStoredValue($0.id, .password), $0.login.password) }, uniquingKeysWith: { first, _ in first })
            let written = await Task.detached { Result { try values.write(passwords) } }.value
            var kept = batch
            if case .failure(let error) = written {
                kept = []
                for entry in batch { unconfirmedAdds[entry.id] = nil }
                outcome.failed += batch.count
                environment.log("vault import values not saved items=\(batch.count) error=\(Self.describe(error))")
                await deleteValues(Set(passwords.keys), because: "the import batch was not saved")
            }
            if !kept.isEmpty {
                let drafts = kept.map { entry in
                    settings.draft(id: entry.id, name: entry.login.name, host: entry.login.host, username: entry.login.username, source: source)
                }
                let stop = await sendImportBatch(drafts, generation: generation, outcome: &outcome)
                if stop {
                    // The Host refused or did not answer: the batches after it would meet the same.
                    for id in ids[start...] { unconfirmedAdds[id] = nil }
                    outcome.failed += plan.new.count - start
                    done += plan.new.count - start
                    start = plan.new.count
                }
            }
            done += batch.count
            progress(done, total)
        }
        settleUnconfirmedAdds()

        var updateStart = 0
        while updateStart < plan.updates.count {
            let end = min(updateStart + Self.hostBatchLimit, plan.updates.count)
            let batch = plan.updates[updateStart..<end].map { (id: $0.itemID, password: $0.password) }
            updateStart = end
            if Task.isCancelled {
                outcome.failed += plan.updates.count - (updateStart - batch.count)
                break
            }
            // An item removed since the plan was made has nothing to update; writing would leave a value nobody owns.
            let live = batch.filter { item(id: $0.id) != nil }
            outcome.failed += batch.count - live.count
            let passwords = Dictionary(live.map { (PickyVaultStoredValue($0.id, .password), $0.password) }, uniquingKeysWith: { first, _ in first })
            let written = await Task.detached { Result { try values.write(passwords) } }.value
            switch written {
            case .success:
                outcome.updated += passwords.count
                for value in passwords.keys { itemsWithoutValue.remove(value.itemID) }
            case .failure(let error):
                // A failed write may have replaced some; the next import compares again.
                outcome.failed += passwords.count
                environment.log("vault import values not replaced items=\(passwords.count) error=\(Self.describe(error))")
            }
            done += batch.count
            progress(done, total)
        }
        if !plan.updates.isEmpty { scheduleValueCheck(deletesUnknown: false) }
        return outcome
    }

    /// Sends one batch and settles each of its items. Returns true when the batches after it should not be sent.
    private func sendImportBatch(_ drafts: [PickyVaultItemDraft], generation: Int, outcome: inout PickyVaultImportOutcome) async -> Bool {
        do {
            let result = try await perform(.createVaultItems(drafts))
            guard let created = result.created else { throw PickyVaultStoreError.malformedResult }
            let createdIDs = Set(created)
            let rejected = Set((result.rejected ?? []).map(\.index))
            var discarded: Set<PickyVaultStoredValue> = []
            for (position, draft) in drafts.enumerated() {
                if rejected.contains(position) {
                    unconfirmedAdds[draft.id] = nil
                    discarded.insert(PickyVaultStoredValue(draft.id, .password))
                    outcome.failed += 1
                } else if createdIDs.contains(draft.id) {
                    outcome.created += 1
                    unconfirmedAdds[draft.id] = items.contains { $0.id == draft.id } ? nil : .succeeded
                } else {
                    // Neither made nor rejected: the Host's list decides.
                    unconfirmedAdds[draft.id] = .unknown(generation: generation)
                    outcome.failed += 1
                }
            }
            await deleteValues(discarded, because: "the Host rejected the login")
            return false
        } catch {
            switch error as? PickyVaultStoreError {
            case .refused?, .notSent?:
                for draft in drafts { unconfirmedAdds[draft.id] = nil }
                await deleteValues(Set(drafts.map { PickyVaultStoredValue($0.id, .password) }), because: "the import batch was not taken")
            default:
                environment.log("vault import batch has no answer items=\(drafts.count)")
                for draft in drafts { unconfirmedAdds[draft.id] = .unknown(generation: generation) }
            }
            outcome.failed += drafts.count
            return true
        }
    }

    // MARK: - Uses, remembered permissions, waiting uses

    /// The most recent uses, newest first.
    func listUses(itemID: String? = nil, limit: Int? = nil) async throws -> [PickyVaultUse] {
        try await perform(.listVaultUses(itemId: itemID, limit: limit)).uses ?? []
    }

    /// Takes back "this Pickle may use the item until it ends"; the Pickle is asked again at its next use. `secret` names the one
    /// permission to take back (the password's or the OTP's); without it both of the session's go.
    func revokeGrant(itemID: String, sessionID: String, secret: PickyVaultSecret? = nil) async throws {
        _ = try await perform(.revokeVaultGrant(itemId: itemID, sessionId: sessionID, secret: secret))
        grants.removeAll { $0.itemId == itemID && $0.sessionId == sessionID && (secret == nil || $0.secret == secret) }
    }

    /// Answers a waiting use. The card stays until the Host's snapshot no longer lists the use: a command that did not go
    /// through leaves the use going ahead at its time, and the card has to say so.
    func resolveNotice(_ noticeID: String, action: PickyVaultNoticeAction) async {
        guard noticeResolutions[noticeID] != .resolving else { return }
        noticeResolutions[noticeID] = .resolving
        do {
            _ = try await perform(.resolveVaultNotice(noticeID, action: action))
        } catch {
            environment.log("vault notice not resolved notice=\(noticeID) error=\(Self.describe(error))")
            // The use may have gone ahead already (its time came); then the card is gone and there is nothing to say.
            noticeResolutions[noticeID] = notices.contains { $0.id == noticeID } ? .failed(action) : nil
        }
    }

    // MARK: - OTP

    /// Registers the OTP of a login from the Hub: the seed goes to the Keychain, then the Host is told the login has an OTP. The
    /// seed is deleted again only when the Host did not take it (refused, or never got the command); with no answer at all it stays
    /// until the Host's list says which it is, like an add. `settings` are the approval the Host applies (its default on a first
    /// registration); an item that already has an OTP whose seed this Mac lost keeps the settings it has.
    func registerOtp(itemID: String, totp: PickyTOTP, settings: PickyVaultOtpSettings? = nil) async throws {
        let generation = connectionGeneration
        unconfirmedOtps[itemID] = .inFlight
        do {
            try await writeOffMain(totp.normalizedLink, itemID: itemID, slot: .otp)
        } catch {
            unconfirmedOtps[itemID] = nil
            environment.log("vault otp seed not saved item=\(itemID) error=\(Self.describe(error))")
            throw PickyVaultStoreError.keychain
        }
        // A first registration names the Host's defaults only (no time limit to clear); a kept item sends all three of its numbers.
        let defaults = PickyVaultOtpSettings.registrationDefault
        let patch = PickyVaultItemPatch(otp: .set(settings.map(PickyVaultOtpPatch.init) ?? PickyVaultOtpPatch(approval: defaults.approval, notifySeconds: defaults.notifySeconds)))
        do {
            _ = try await perform(.updateVaultItem(itemID, patch: patch))
        } catch {
            switch error as? PickyVaultStoreError {
            case .refused?, .notSent?:
                unconfirmedOtps[itemID] = nil
                await deleteValues([PickyVaultStoredValue(itemID, .otp)], because: "the OTP was not taken")
            default:
                environment.log("vault otp registration has no answer item=\(itemID)")
                unconfirmedOtps[itemID] = .unknown(generation: generation)
                settleUnconfirmedOtps()
            }
            throw error
        }
        // The Host took it; its list has not shown the OTP yet unless it already did.
        let alreadyListed = items.first { $0.id == itemID }?.otp != nil
        if let index = items.firstIndex(where: { $0.id == itemID }) { items[index] = items[index].applying(patch) }
        itemsWithoutOtp.remove(itemID)
        unconfirmedOtps[itemID] = alreadyListed ? nil : .succeeded
    }

    /// Removes a login's OTP on the Host, then its seed from the Keychain. A refused removal keeps the seed.
    func removeOtp(itemID: String) async throws {
        // While the removal is on its way the item shows no OTP, and a cleanup that looked now would take the seed for a leftover
        // even if the Host then refuses.
        unconfirmedOtps[itemID] = .inFlight
        defer { if unconfirmedOtps[itemID] == .inFlight { unconfirmedOtps[itemID] = nil } }
        try await update(itemID, patch: PickyVaultItemPatch(otp: .remove))
        itemsWithoutOtp.remove(itemID)
        await deleteValues([PickyVaultStoredValue(itemID, .otp)], because: "the OTP was removed")
        scheduleValueCheck(deletesUnknown: true)
    }

    /// Reads the setup a login's OTP seed holds, off the main actor. Nil when this Mac holds none (or what it holds is no key).
    func otpSetup(of itemID: String) async -> PickyTOTP? {
        let values = environment.values
        let link = await Task.detached { try? values.read(itemID: itemID, slot: .otp) }.value
        guard let link, case .success(let totp) = PickyTOTP.parse(link) else { return nil }
        return totp
    }

    /// An agent asked for an OTP to be registered from a screenshot of the page that shows its QR. The app reads the QR, keeps the
    /// seed, and tells the Host only who it is for. The image is the Host's file: it is read, never deleted or moved. A login that
    /// already has an OTP (or one being added or removed) keeps its seed: the request is refused before anything is written.
    private func enroll(_ request: PickyVaultOtpEnrollRequest) {
        let requestID = request.requestId
        let itemID = request.itemId
        let imagePath = request.imagePath
        let generation = connectionGeneration
        answers[requestID] = Task { @MainActor [weak self] in
            // Reading the image can take a moment, so it leaves the main actor.
            let read = await Task.detached { () -> Result<PickyTOTP, PickyVaultOtpEnrollFailure> in
                switch PickyQRReader.totp(inFileAt: URL(fileURLWithPath: imagePath)) {
                case .failure(.noQR), .failure(.unreadable): return .failure(.noQR)
                case .failure(.notAKey): return .failure(.unsupported)
                case .success(let totp): return .success(totp)
                }
            }.value
            guard let self else { return }
            defer { self.answers[requestID] = nil }
            var outcome = read
            if case .success(let totp) = read { outcome = await self.keepEnrolledSeed(totp, itemID: itemID, generation: generation) }
            let command: PickyCommandEnvelope
            switch outcome {
            case .success(let totp):
                command = .completeVaultOtpEnroll(requestID, issuer: totp.issuer, account: totp.account)
            case .failure(.noQR):
                command = .failVaultOtpEnroll(requestID, errorCode: PickyVaultOtpEnrollErrorCode.noQR)
            case .failure(.unsupported):
                command = .failVaultOtpEnroll(requestID, errorCode: PickyVaultOtpEnrollErrorCode.unsupported)
            case .failure(.alreadyHasOtp):
                // The contract has no code for "already has one"; the Host refuses that before asking, so this is a race, and the
                // nearest answer is that the app does not take this registration.
                self.environment.log("vault otp enroll refused, the item has an OTP item=\(itemID)")
                command = .failVaultOtpEnroll(requestID, errorCode: PickyVaultOtpEnrollErrorCode.unsupported)
            case .failure(.keychain(let description)):
                self.environment.log("vault otp seed not saved item=\(itemID) error=\(description)")
                command = .failVaultOtpEnroll(requestID, errorCode: PickyVaultOtpEnrollErrorCode.keychainFailed)
            }
            // A request belongs to the connection it came on; the Host that asked is gone.
            guard self.connectionGeneration == generation else {
                self.environment.log("vault otp enroll answer dropped, the connection changed request=\(requestID)")
                return
            }
            do {
                try await self.environment.send(command)
            } catch {
                self.environment.log("vault otp enroll answer not sent request=\(requestID)")
            }
            if case .success = outcome { self.awaitOtpAttached(itemID: itemID) }
        }
    }

    /// Writes the seed an agent's registration read, unless the login has an OTP already (or one is being added or removed), which
    /// the write would overwrite. Until the Host's list shows the OTP the seed is the item's (`.succeeded`).
    private func keepEnrolledSeed(_ totp: PickyTOTP, itemID: String, generation: Int) async -> Result<PickyTOTP, PickyVaultOtpEnrollFailure> {
        guard connectionGeneration == generation else { return .failure(.noQR) } // no one is waiting for the answer
        guard item(id: itemID)?.otp == nil, unconfirmedOtps[itemID] == nil else { return .failure(.alreadyHasOtp) }
        // Held while the Keychain is written, so a second registration or a Hub one for the item meets it as under way.
        unconfirmedOtps[itemID] = .inFlight
        let values = environment.values
        let link = totp.normalizedLink
        let write = await Task.detached { Result { try values.write(link, itemID: itemID, slot: .otp) } }.value
        if case .failure(let error) = write {
            if unconfirmedOtps[itemID] == .inFlight { unconfirmedOtps[itemID] = nil }
            return .failure(.keychain(Self.describe(error)))
        }
        guard connectionGeneration == generation else {
            // The Host that asked is gone and will not attach it; the next list (or this check, when it came already) settles it.
            if unconfirmedOtps[itemID] == .inFlight { unconfirmedOtps[itemID] = nil }
            scheduleValueCheck(deletesUnknown: true)
            return .success(totp)
        }
        unconfirmedOtps[itemID] = .succeeded
        return .success(totp)
    }

    /// After the app answered an agent's registration: the Host attaches the OTP and publishes the list at once. If a list seen
    /// once the grace is over still shows none, the seed is nobody's and is deleted. Checked on every list, and on a timer so that
    /// a quiet Host does not leave it behind until the next connection.
    private func awaitOtpAttached(itemID: String) {
        guard unconfirmedOtps[itemID] == .succeeded else { return }
        let deadline = ContinuousClock.now + environment.otpEnrollGrace
        otpAnswerDeadlines[itemID] = deadline
        Task { @MainActor [weak self] in
            try? await Task.sleep(until: deadline, clock: .continuous)
            self?.settleUnconfirmedOtps()
        }
    }

    // MARK: - Reading values for the user

    /// An item's token, or a login's password, for the detail dialog's "show" and "copy". Read when the user asks, from the Keychain
    /// off the main actor; the caller keeps it only while it is on screen. Nil when this Mac holds none.
    func readValue(of itemID: String) async throws -> String? {
        let values = environment.values
        let slot = primarySlot(of: itemID)
        let read = await Task.detached { Result { try values.read(itemID: itemID, slot: slot) } }.value
        do { return try read.get() } catch {
            environment.log("vault value not read for the user item=\(itemID) error=\(Self.describe(error))")
            throw PickyVaultStoreError.keychain
        }
    }

    /// A Keychain write waits on any other Vault call that waits on a system prompt, so it never runs on the main actor.
    private func writeOffMain(_ value: String, itemID: String, slot: PickyVaultValueSlot) async throws {
        let values = environment.values
        try await Task.detached { try values.write(value, itemID: itemID, slot: slot) }.value
    }

    private func primarySlot(of itemID: String) -> PickyVaultValueSlot {
        item(id: itemID)?.kind == .login ? .password : .token
    }

    // MARK: - The value holder

    /// Answers the Host's request for a value from the Keychain. A missing value and a Keychain failure are different answers:
    /// the Host tells the agent the first is "not set up" and the second is a failure. For `otpCode` the seed stays here and the
    /// answer is the code it makes now with the seconds it still holds.
    private func answer(_ request: PickyVaultValueRequest) {
        let values = environment.values
        let requestID = request.requestId
        let itemID = request.itemId
        let field = request.field
        let generation = connectionGeneration
        answers[requestID] = Task { @MainActor [weak self] in
            let command: PickyCommandEnvelope
            switch field {
            case PickyVaultValueField.token, PickyVaultValueField.password:
                let slot: PickyVaultValueSlot = field == PickyVaultValueField.token ? .token : .password
                // The Keychain call can wait on a system prompt, so it leaves the main actor.
                let read = await Task.detached { Result { try values.read(itemID: itemID, slot: slot) } }.value
                switch read {
                case .success(let value?): command = .completeVaultValueRequest(requestID, value: value)
                case .success(nil): command = .failVaultValueRequest(requestID, errorCode: PickyVaultValueErrorCode.missing)
                case .failure(let error):
                    self?.environment.log("vault value not read item=\(itemID) error=\(Self.describe(error))")
                    command = .failVaultValueRequest(requestID, errorCode: PickyVaultValueErrorCode.keychainFailed)
                }
            case PickyVaultValueField.otpCode:
                let read = await Task.detached { Result { try values.read(itemID: itemID, slot: .otp) } }.value
                switch read {
                case .success(let link?):
                    if case .success(let totp) = PickyTOTP.parse(link) {
                        let now = Date()
                        command = .completeVaultValueRequest(requestID, value: totp.code(at: now), expiresInSeconds: totp.secondsRemaining(at: now))
                    } else {
                        command = .failVaultValueRequest(requestID, errorCode: PickyVaultValueErrorCode.missing)
                    }
                case .success(nil): command = .failVaultValueRequest(requestID, errorCode: PickyVaultValueErrorCode.missing)
                case .failure(let error):
                    self?.environment.log("vault value not read item=\(itemID) error=\(Self.describe(error))")
                    command = .failVaultValueRequest(requestID, errorCode: PickyVaultValueErrorCode.keychainFailed)
                }
            default:
                command = .failVaultValueRequest(requestID, errorCode: PickyVaultValueErrorCode.missing)
            }
            guard let self else { return }
            defer { self.answers[requestID] = nil }
            // A request belongs to the connection it came on; the Host that asked is gone, and the next one asks again.
            guard self.connectionGeneration == generation else {
                self.environment.log("vault value answer dropped, the connection changed request=\(requestID)")
                return
            }
            do {
                // Not behind the management commands: the Host waits a bounded time for this answer.
                try await self.environment.send(command)
            } catch {
                self.environment.log("vault value answer not sent request=\(requestID)")
            }
        }
    }

    /// Keeps the value of an item `picky vault-add` made (docs/vault-implementation.md 13.3). The Host created the item before it
    /// asked, turned off, and turns it on when this answers; when the Keychain does not take the value the Host removes the item.
    /// The value is written and dropped: it is in no log line and no state of this store.
    private func keep(_ request: PickyVaultValueStoreRequest) {
        let values = environment.values
        let requestID = request.requestId
        let itemID = request.itemId
        let generation = connectionGeneration
        let slot: PickyVaultValueSlot? = switch request.field {
        case PickyVaultValueField.token: .token
        case PickyVaultValueField.password: .password
        default: nil
        }
        // The Host's list reaches this connection before the request does. Should it not have, the Host still has the item, and
        // the cleanup of values without an item must leave this one alone until the list shows it.
        let wasListed = item(id: itemID) != nil
        if !wasListed, unconfirmedAdds[itemID] == nil { unconfirmedAdds[itemID] = .succeeded }
        let value = request.value
        answers[requestID] = Task { @MainActor [weak self] in
            var kept = false
            if let slot {
                // The Keychain call can wait on the system, so it leaves the main actor.
                let write = await Task.detached { Result { try values.write(value, itemID: itemID, slot: slot) } }.value
                switch write {
                case .success: kept = true
                case .failure(let error): self?.environment.log("vault value not kept item=\(itemID) error=\(Self.describe(error))")
                }
            }
            guard let self else { return }
            defer { self.answers[requestID] = nil }
            // A request belongs to the connection it came on. The Host that asked is gone, and the first list of the next one says
            // whether the item is there: the cleanup it runs takes the value when it is not.
            guard self.connectionGeneration == generation else {
                self.environment.log("vault value store answer dropped, the connection changed request=\(requestID)")
                return
            }
            // The Host gave up waiting and removed the item while the Keychain was written: the value is nobody's.
            if kept, wasListed, self.item(id: itemID) == nil {
                await self.deleteValues([itemID], because: "the item was removed before its value was kept")
                kept = false
            }
            if kept {
                self.itemsWithoutValue.remove(itemID)
            } else if !wasListed, self.unconfirmedAdds[itemID] == .succeeded {
                self.unconfirmedAdds[itemID] = nil
            }
            do {
                try await self.environment.send(kept ? .completeVaultValueStore(requestID) : .failVaultValueStore(requestID))
            } catch {
                self.environment.log("vault value store answer not sent request=\(requestID)")
            }
        }
    }

    // MARK: - Values and the Host's list

    /// Looks again at whether this Mac holds the value of each item (the detail dialog opens on it). Reads no value.
    func refreshValuePresence() {
        guard hasSnapshot else { return }
        scheduleValueCheck(deletesUnknown: false)
    }

    /// Deletes every secret of items off the main actor, and logs the ones the Keychain would not give up.
    private func deleteValues(_ itemIDs: Set<String>, because reason: String) async {
        await deleteValues(Set(itemIDs.flatMap { PickyVaultStoredValue.all(of: $0) }), because: reason)
    }

    /// Deletes these secrets off the main actor, and logs the ones the Keychain would not give up.
    private func deleteValues(_ stored: Set<PickyVaultStoredValue>, because reason: String) async {
        guard !stored.isEmpty else { return }
        let values = environment.values
        let deleted = await Task.detached { Result { try values.delete(stored) } }.value
        if case .failure(let error) = deleted {
            let itemIDs = Set(stored.map(\.itemID)).sorted()
            environment.log("vault value not deleted (\(reason)) items=\(itemIDs.prefix(5).joined(separator: ","))\(itemIDs.count > 5 ? ",…" : "") count=\(itemIDs.count) error=\(Self.describe(error))")
        }
    }

    /// Looks at which secrets this Mac holds, off the main actor, against the Host's list: items without a value (and logins
    /// without their OTP seed) are flagged, and when `deletesUnknown` the secrets of items the Host does not list are deleted, and
    /// so are the seeds of items the Host lists without an OTP. An add or a registration that has not shown in the list yet is not
    /// unknown.
    private func scheduleValueCheck(deletesUnknown: Bool) {
        let values = environment.values
        let generation = connectionGeneration
        valueCheckSequence += 1
        let sequence = valueCheckSequence
        // The first check of the app moves the values kept the way of before, asking nothing (PickyVaultKeychain).
        let migrates = !legacyValuesMoved
        legacyValuesMoved = true
        enqueueMaintenance { [weak self] in
            let stored = await Task.detached { () -> Set<PickyVaultStoredValue>? in
                if migrates { values.migrateLegacyValues() }
                return try? values.storedValues()
            }.value
            guard let self, let stored, self.connectionGeneration == generation, self.hasSnapshot else { return }
            if sequence == self.valueCheckSequence {
                let missing = Set(self.visibleItems.filter { !stored.contains(PickyVaultStoredValue($0.id, $0.kind == .login ? .password : .token)) }.map(\.id))
                if missing != self.itemsWithoutValue { self.itemsWithoutValue = missing }
                let missingOtp = Set(self.visibleItems.filter { $0.otp != nil && !stored.contains(PickyVaultStoredValue($0.id, .otp)) }.map(\.id))
                if missingOtp != self.itemsWithoutOtp { self.itemsWithoutOtp = missingOtp }
            }
            guard deletesUnknown else { return }
            // Decided now, after the wait: the list and the adds under way are what they are at this moment.
            let listed = Dictionary(self.items.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let unknown = stored.filter { value in
                guard let item = listed[value.itemID] else { return self.unconfirmedAdds[value.itemID] == nil }
                return value.slot == .otp && item.otp == nil && self.unconfirmedOtps[value.itemID] == nil
            }
            await self.deleteValues(unknown, because: "the Host has no such item or OTP")
        }
    }

    /// Settles the adds that had no answer: the Host's list shows the item (it was saved), or a later connection's list does
    /// not (it never was, and its value is nobody's).
    private func settleUnconfirmedAdds() {
        guard hasSnapshot else { return }
        let listed = Set(items.map(\.id))
        var abandoned: Set<String> = []
        for (itemID, state) in unconfirmedAdds {
            switch state {
            case .inFlight: continue
            case .succeeded:
                if listed.contains(itemID) { unconfirmedAdds[itemID] = nil }
            case .unknown(let generation):
                if listed.contains(itemID) {
                    unconfirmedAdds[itemID] = nil
                } else if connectionGeneration > generation {
                    unconfirmedAdds[itemID] = nil
                    abandoned.insert(itemID)
                }
            }
        }
        guard !abandoned.isEmpty else { return }
        enqueueMaintenance { [weak self] in
            guard let self else { return }
            let stillUnlisted = abandoned.subtracting(self.items.map(\.id)).subtracting(self.unconfirmedAdds.keys)
            await self.deleteValues(stillUnlisted, because: "the Host never took the add")
        }
    }

    /// Settles the OTP seeds that had no answer, as `settleUnconfirmedAdds` does for an item's value: the Host's list shows the OTP
    /// (the seed is the item's), or a later connection's list does not (it never was, and the seed is nobody's).
    private func settleUnconfirmedOtps() {
        guard hasSnapshot else { return }
        let withOtp = Set(items.filter { $0.otp != nil }.map(\.id))
        var abandoned: Set<PickyVaultStoredValue> = []
        for (itemID, state) in unconfirmedOtps {
            switch state {
            case .inFlight: continue
            case .succeeded:
                if withOtp.contains(itemID) {
                    unconfirmedOtps[itemID] = nil
                    otpAnswerDeadlines[itemID] = nil
                } else if let deadline = otpAnswerDeadlines[itemID], ContinuousClock.now >= deadline {
                    // The Host answered long enough ago to have shown the OTP, and has not: it did not attach it.
                    unconfirmedOtps[itemID] = nil
                    otpAnswerDeadlines[itemID] = nil
                    abandoned.insert(PickyVaultStoredValue(itemID, .otp))
                }
            case .unknown(let generation):
                if withOtp.contains(itemID) {
                    unconfirmedOtps[itemID] = nil
                } else if connectionGeneration > generation {
                    unconfirmedOtps[itemID] = nil
                    abandoned.insert(PickyVaultStoredValue(itemID, .otp))
                }
            }
        }
        guard !abandoned.isEmpty else { return }
        enqueueMaintenance { [weak self] in
            guard let self else { return }
            let stillWithout = abandoned.filter { value in
                !self.items.contains { $0.id == value.itemID && $0.otp != nil } && self.unconfirmedOtps[value.itemID] == nil
            }
            await self.deleteValues(stillWithout, because: "the Host never took the OTP")
        }
    }

    private func enqueueMaintenance(_ work: @escaping @MainActor () async -> Void) {
        let previous = maintenanceTail
        maintenanceTail = Task { @MainActor in
            await previous.value
            await work()
        }
    }

    // MARK: - Sending

    /// Sends `command` and waits for the Host's `vaultCommandResult`, or throws why there is none.
    private func perform(_ command: PickyCommandEnvelope) async throws -> PickyVaultCommandResult {
        let commandID = command.id
        let timeout = environment.commandTimeout
        return try await withCheckedThrowingContinuation { continuation in
            let timer = Task { @MainActor [weak self] in
                try? await Task.sleep(for: timeout)
                guard !Task.isCancelled else { return }
                self?.resolve(commandID, with: .failure(PickyVaultStoreError.timedOut))
            }
            pending[commandID] = PendingCommand(continuation: continuation, timeout: timer)
            let work = enqueue(command)
            Task { @MainActor [weak self] in
                do { try await work.value } catch {
                    self?.environment.log("vault command not sent: \(Self.describe(error))")
                    self?.resolve(commandID, with: .failure(PickyVaultStoreError.notSent(String(describing: type(of: error)))))
                }
            }
        }
    }

    /// Finishes the one waiting call for `commandID`, if it is still waiting.
    private func resolve(_ commandID: String, with result: Result<PickyVaultCommandResult, Error>) {
        guard let entry = pending.removeValue(forKey: commandID) else { return }
        entry.timeout.cancel()
        entry.continuation.resume(with: result)
    }

    private func failAllPending(_ error: PickyVaultStoreError) {
        for commandID in Array(pending.keys) { resolve(commandID, with: .failure(error)) }
    }

    private func enqueue(_ command: PickyCommandEnvelope) -> Task<Void, Error> {
        let previous = sendTail
        let work = Task { @MainActor [send = environment.send] in
            await previous.value
            try await send(command)
        }
        sendTail = Task { _ = try? await work.value }
        return work
    }

    /// An error as the log may carry it: its type and, for the Keychain, its status. Never a value.
    private nonisolated static func describe(_ error: Error) -> String {
        if let error = error as? PickyVaultValueStoreError {
            switch error {
            case .keychain(let status): return "keychain status=\(status)"
            case .needsUser: return "keychain would ask the user"
            case .bundleOpenToAnyApp: return "keychain values item is open to any app"
            }
        }
        return String(describing: type(of: error))
    }

    /// Waits until every command handed to the connection so far was sent, and the value answers and checks under way are done.
    func settleForTesting() async {
        await sendTail.value
        await maintenanceTail.value
        for task in Array(answers.values) { await task.value }
    }
}

/// Why an OTP registration from a screenshot did not finish.
private nonisolated enum PickyVaultOtpEnrollFailure: Error, Sendable {
    case noQR
    case unsupported
    /// The login has an OTP already, or one is being added or removed.
    case alreadyHasOtp
    case keychain(String)
}

/// What an import did: how many items it made and updated, and how many logins it could not.
nonisolated struct PickyVaultImportOutcome: Equatable, Sendable {
    var created = 0
    var updated = 0
    var failed = 0
}

/// The settings an import gives every new login (docs/vault-implementation.md 12): the two choices of the list's row, made once in the
/// review instead of row by row afterwards. The defaults are the Host's own.
struct PickyVaultImportSettings: Equatable, Sendable {
    var subject: PickyVaultSubjectChoice = .both
    var approval: PickyVaultApprovalChoice = .notify(seconds: 5)

    /// A new login as the import sends it. It starts off: the user turns on the ones agents may use (docs/vault-plan.md 5).
    func draft(id: String, name: String, host: String, username: String, source: PickyVaultSource?) -> PickyVaultItemDraft {
        var item = PickyVaultNewItem(name: name, kind: .login, username: username, hosts: [host])
        item.subject = subject.subject
        item.enabled = false
        approval.applying(to: &item)
        var draft = item.draft(id: id)
        draft.source = source
        return draft
    }
}

/// What a waiting use's card shows besides the countdown: nothing until the user answers it.
nonisolated enum PickyVaultNoticeResolution: Equatable, Sendable {
    /// The answer is on its way to the Host; the buttons wait.
    case resolving
    /// The Host did not take the answer, so the use still goes ahead at its time. The buttons work again.
    case failed(PickyVaultNoticeAction)
}

/// What the Add dialog collects. The Host fills in what is left out (every method and path, "notify, use after 5 seconds", both kinds of requester).
nonisolated struct PickyVaultNewItem: Equatable, Sendable {
    var name: String
    var kind: PickyVaultKind = .token
    /// A login's username (empty when it has none). Nil for a token.
    var username: String?
    var hosts: [String]
    var header: String = PickyVaultTarget.defaultHeader
    var prefix: String = PickyVaultTarget.defaultPrefix
    var methods: [String]?
    var pathPrefixes: [String]?
    var subject: PickyVaultSubject?
    var approval: PickyVaultApproval?
    var notifySeconds: Int?
    var askTimeoutSeconds: Int?
    var enabled: Bool?
    /// When to use the item, for agents to read. Nil for none.
    var note: String?

    /// Where the item's value is kept: the token, or a login's password.
    var primarySlot: PickyVaultValueSlot { kind == .login ? .password : .token }

    func draft(id: String) -> PickyVaultItemDraft {
        PickyVaultItemDraft(
            id: id,
            name: name,
            kind: kind,
            target: kind == .login
                ? PickyVaultTarget(hosts: hosts, username: username ?? "")
                : PickyVaultTarget(hosts: hosts, header: header, prefix: prefix, methods: methods, pathPrefixes: pathPrefixes),
            enabled: enabled,
            subject: subject,
            approval: approval,
            notifySeconds: notifySeconds,
            askTimeoutSeconds: askTimeoutSeconds,
            note: note
        )
    }
}
