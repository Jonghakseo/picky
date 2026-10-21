//
//  PickyProjectionBootstrapTracker.swift
//  Picky
//
//  Bootstrap correlation for the app's one connection, which reaches the Host.
//  The Host decides which daemon owns a session and which sessions exist; this
//  only keeps the checks that still mean something on a single connection: a
//  completion counts for the current registration's bootstrap id, once, at the
//  epoch its snapshots carried, and never when it is partial. The router owns
//  transport state and calls into this; the tracker never touches sockets or
//  timers.
//

import Foundation

struct PickyProjectionBootstrapTracker: Equatable {
    enum SnapshotOutcome: Equatable {
        /// The snapshot belongs to the current bootstrap and its session is now known.
        case accepted
        /// No bootstrap is current; the frame is still forwarded.
        case noCurrentBootstrap
        /// The bootstrap observed a second epoch and is poisoned until the connection registers again.
        case epochMismatch
    }

    enum CompletionOutcome: Equatable {
        case discard(reason: String)
        /// Accepted and counted, but the Host says its membership may omit live sessions, so nothing is removed.
        case partial
        case reconcile(removedSessionIDs: Set<String>)
    }

    private struct Expectation: Equatable {
        let bootstrapID: String
        var epoch: String?
        /// A bootstrap that observes more than one epoch cannot prove a coherent
        /// membership cutover. It stays poisoned until the next registration.
        var failed = false
        var completionAccepted = false
    }

    private var expectation: Expectation?
    /// Sessions the Host has sent a snapshot for. They survive a dropped
    /// connection, so the next completion can prune what the Host no longer has.
    private var knownSessionIDs = Set<String>()

    /// A capability registration starts a bootstrap for this connection.
    mutating func beginBootstrap(bootstrapID: String) {
        expectation = Expectation(bootstrapID: bootstrapID)
    }

    /// A dropped connection ends its bootstrap. Every card stays until a later
    /// completion on a new registration says it is gone.
    mutating func invalidateBootstrap() {
        expectation = nil
    }

    mutating func recordSnapshot(sessionID: String, epoch: String) -> SnapshotOutcome {
        guard var current = expectation else { return .noCurrentBootstrap }
        if let expectedEpoch = current.epoch, expectedEpoch != epoch {
            current.failed = true
            expectation = current
            return .epochMismatch
        }
        current.epoch = epoch
        expectation = current
        knownSessionIDs.insert(sessionID)
        return .accepted
    }

    /// Validates a completion against the current registration and epoch, then
    /// computes which known sessions the completed index no longer lists.
    mutating func acceptCompletion(
        bootstrapID: String,
        epoch: String,
        membership: Set<String>,
        partial: Bool
    ) -> CompletionOutcome {
        guard var current = expectation, current.bootstrapID == bootstrapID, !current.failed else {
            return .discard(reason: "stale or bootstrapId mismatch")
        }
        guard current.epoch == nil || current.epoch == epoch else { return .discard(reason: "epoch mismatch") }
        guard !current.completionAccepted else { return .discard(reason: "duplicate") }
        current.completionAccepted = true
        expectation = current
        guard !partial else { return .partial }
        let removed = knownSessionIDs.subtracting(membership)
        knownSessionIDs.subtract(removed)
        return .reconcile(removedSessionIDs: removed)
    }
}
