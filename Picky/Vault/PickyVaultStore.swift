//
//  PickyVaultStore.swift
//  Picky
//
//  The app's side of Vault (인증 정보). The Host keeps the items, the rules, the remembered permissions, and the use log
//  (docs/vault-implementation.md): the app draws the snapshot the Host sends and sends the user's changes as commands. The values
//  of the tokens are the app's alone. They live in the Keychain, and the Host asks for one (`vaultValueRequested`) each time it
//  uses a token, which this store answers from the Keychain. A value is never cached, logged, or kept in an event.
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

    private let environment: Environment
    private var lastRevision = -1
    private var pending: [String: PendingCommand] = [:]
    /// The last command handed to the connection: commands go out one after the other, in the order they were made.
    private var sendTail: Task<Void, Never> = Task {}
    private var observation: Task<Void, Never>?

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
        failAllPending(.disconnected)
        items = []
        grants = []
        notices = []
        hasSnapshot = false
        lastRevision = -1
    }

    func apply(_ event: PickyVaultEvent) {
        switch event {
        case .snapshot(let snapshot): apply(snapshot)
        case .commandResult(let result): resolve(result.commandId, with: .success(result))
        case .valueRequested(let request): answer(request)
        }
    }

    func apply(_ snapshot: PickyVaultSnapshot) {
        guard snapshot.revision >= lastRevision else { return }
        lastRevision = snapshot.revision
        items = snapshot.items
        grants = snapshot.grants
        notices = snapshot.notices.sorted { $0.firesAt < $1.firesAt }
        hasSnapshot = true
    }

    /// An `error` answered one of the Vault commands. Returns true when it was one of ours, so nothing else reacts to it.
    func handleError(commandID: String?, code: String, message: String) -> Bool {
        guard PickyVaultCommandID.owns(commandID), let commandID else { return false }
        environment.log("vault command refused code=\(code) command=\(commandID)")
        resolve(commandID, with: .failure(PickyVaultStoreError.refused(code: code, message: message)))
        return true
    }

    // MARK: - Items

    /// Adds a token. The value goes to the Keychain first, because the Host asks for it the moment it can use the item;
    /// when the Host does not take the item, the value is deleted again.
    func createItem(_ input: PickyVaultNewItem, value: String) async throws {
        let value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { throw PickyVaultStoreError.emptyValue }
        let itemID = UUID().uuidString.lowercased()
        do {
            try environment.values.write(value, itemID: itemID)
        } catch {
            environment.log("vault value not saved item=\(itemID) error=\(Self.describe(error))")
            throw PickyVaultStoreError.keychain
        }
        do {
            _ = try await perform(.createVaultItem(input.draft(id: itemID)))
        } catch {
            do { try environment.values.delete(itemID: itemID) } catch {
                environment.log("vault value not deleted after a refused add item=\(itemID) error=\(Self.describe(error))")
            }
            throw error
        }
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

    /// Removes an item on the Host, then its value from the Keychain.
    func removeItem(_ itemID: String) async throws {
        _ = try await perform(.removeVaultItem(itemID))
        items.removeAll { $0.id == itemID }
        grants.removeAll { $0.itemId == itemID }
        do { try environment.values.delete(itemID: itemID) } catch {
            environment.log("vault value not deleted item=\(itemID) error=\(Self.describe(error))")
        }
    }

    /// Replaces an item's value. Only the Keychain changes: the Host asks for the value again at the next use.
    func replaceValue(of itemID: String, with value: String) throws {
        let value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { throw PickyVaultStoreError.emptyValue }
        do {
            try environment.values.write(value, itemID: itemID)
        } catch {
            environment.log("vault value not replaced item=\(itemID) error=\(Self.describe(error))")
            throw PickyVaultStoreError.keychain
        }
    }

    // MARK: - Uses, remembered permissions, waiting uses

    /// The most recent uses, newest first.
    func listUses(itemID: String? = nil, limit: Int? = nil) async throws -> [PickyVaultUse] {
        try await perform(.listVaultUses(itemId: itemID, limit: limit)).uses ?? []
    }

    /// Takes back "this Pickle may use the item until it ends"; the Pickle is asked again at its next use.
    func revokeGrant(itemID: String, sessionID: String) async throws {
        _ = try await perform(.revokeVaultGrant(itemId: itemID, sessionId: sessionID))
        grants.removeAll { $0.itemId == itemID && $0.sessionId == sessionID }
    }

    /// Answers a waiting use. The card goes away at once; the Host's next snapshot confirms it.
    func resolveNotice(_ noticeID: String, action: PickyVaultNoticeAction) {
        notices.removeAll { $0.id == noticeID }
        Task { @MainActor [weak self] in
            do {
                _ = try await self?.perform(.resolveVaultNotice(noticeID, action: action))
            } catch {
                // The use may have gone ahead already (its time came); the next snapshot says what is still waiting.
                self?.environment.log("vault notice not resolved notice=\(noticeID) error=\(Self.describe(error))")
            }
        }
    }

    // MARK: - The value holder

    /// Answers the Host's request for a value from the Keychain. A missing value and a Keychain failure are different answers:
    /// the Host tells the agent the first is "not set up" and the second is a failure.
    private func answer(_ request: PickyVaultValueRequest) {
        let values = environment.values
        let requestID = request.requestId
        let itemID = request.itemId
        let isToken = request.field == "token"
        Task { @MainActor [weak self] in
            let command: PickyCommandEnvelope
            if isToken {
                // The Keychain call can wait on a system prompt, so it leaves the main actor.
                let read = await Task.detached { Result { try values.read(itemID: itemID) } }.value
                switch read {
                case .success(let value?): command = .completeVaultValueRequest(requestID, value: value)
                case .success(nil): command = .failVaultValueRequest(requestID, errorCode: PickyVaultValueErrorCode.missing)
                case .failure(let error):
                    self?.environment.log("vault value not read item=\(itemID) error=\(Self.describe(error))")
                    command = .failVaultValueRequest(requestID, errorCode: PickyVaultValueErrorCode.keychainFailed)
                }
            } else {
                command = .failVaultValueRequest(requestID, errorCode: PickyVaultValueErrorCode.missing)
            }
            do {
                try await self?.enqueue(command).value
            } catch {
                self?.environment.log("vault value answer not sent request=\(requestID)")
            }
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
    private static func describe(_ error: Error) -> String {
        if let error = error as? PickyVaultValueStoreError, case .keychain(let status) = error { return "keychain status=\(status)" }
        return String(describing: type(of: error))
    }

    /// Waits until every command handed to the connection so far was sent.
    func settleForTesting() async { await sendTail.value }
}

/// What the Add dialog collects. The Host fills in what is left out (every method and path, "ask" before use, both kinds of requester).
nonisolated struct PickyVaultNewItem: Equatable, Sendable {
    var name: String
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

    func draft(id: String) -> PickyVaultItemDraft {
        PickyVaultItemDraft(
            id: id,
            name: name,
            target: PickyVaultTarget(hosts: hosts, header: header, prefix: prefix, methods: methods, pathPrefixes: pathPrefixes),
            enabled: enabled,
            subject: subject,
            approval: approval,
            notifySeconds: notifySeconds,
            askTimeoutSeconds: askTimeoutSeconds
        )
    }
}
