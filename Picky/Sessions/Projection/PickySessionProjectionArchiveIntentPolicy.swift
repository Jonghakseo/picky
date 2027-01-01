//
//  PickySessionProjectionArchiveIntentPolicy.swift
//  Picky
//
//  Pure policy for reconciling an incoming projection's archive flag with an
//  optimistic local archive intent that has not been acknowledged yet.
//

import Foundation

enum PickySessionProjectionArchiveIntentUpdate: Equatable {
    case preserve
    case set(Bool)
    case setAndResolvePending(Bool)
}

enum PickySessionProjectionArchiveIntentPolicy {
    static func snapshotUpdate(
        archived: Bool?,
        origin: PickySessionRecoveryCoordinator.SnapshotOrigin,
        pendingLocalIntent: Bool?,
        locallyArchived: Bool
    ) -> PickySessionProjectionArchiveIntentUpdate {
        // No record: the daemon never heard of an archive or a restore, so what this app remembers stands
        // (`PickySessionArchiveCoordinator.handOverUnrecordedArchives` tells the daemon).
        guard let archived else { return .preserve }
        guard let pendingLocalIntent else {
            // `false` is a record too. Only a restore writes it, for example on the phone while this app was closed.
            // An archive lost on its way after an earlier restore looks the same; the Pickle then shows up again, and nothing is lost.
            // A Pickle already active here has nothing to restore at a bootstrap.
            return archived || locallyArchived || origin == .recovery ? .set(archived) : .preserve
        }
        if archived == pendingLocalIntent { return .setAndResolvePending(archived) }
        // A response to the in-flight recovery request is authoritative
        // even when it conflicts with an optimistic archive intent. It
        // can briefly flicker if the daemon processes the command later,
        // but that later transaction re-applies the archive, whereas
        // preserving the conflict leaves the session hidden forever.
        return origin == .recovery ? .setAndResolvePending(archived) : .preserve
    }

    static func transactionUpdate(
        archived: Bool,
        pendingLocalIntent: Bool?
    ) -> PickySessionProjectionArchiveIntentUpdate {
        guard let pendingLocalIntent else { return .set(archived) }
        guard archived == pendingLocalIntent else { return .preserve }
        return .setAndResolvePending(archived)
    }
}
