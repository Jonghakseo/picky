//
//  PickyHostChildReleaser.swift
//  Picky
//
//  Pickle child daemons belong to the Host: it starts one for a creation command and again for a command
//  that needs one, and it knows which run. The app starts none, so it keeps no list of them and asks the
//  Host when it wants one stopped.
//

import Foundation

/// Stops a Pickle's child daemon. Production asks the Host (`PickyHostChildReleaser`); tests substitute a stub.
@MainActor
protocol PickyChildDaemonReleasing: AnyObject {
    /// Asks the Host which child runs for the session and has it release that generation. Idempotent, and a session with no
    /// child is a no-op. The Host checks the generation, so a child started afterwards is never stopped by an earlier decision.
    /// Returns once the Host has answered (it answers when the daemon's process is gone) or could not be asked.
    func releaseChild(sessionId: String) async
}

@MainActor
final class PickyHostChildReleaser: PickyChildDaemonReleasing {
    private let client: PickyHostClient

    init(client: PickyHostClient) {
        self.client = client
    }

    func releaseChild(sessionId: String) async {
        // A failed listing means the connection dropped; the Host's lease for a child that outlives it is what keeps it from
        // racing the primary, and the daemon is the Host's to stop.
        guard let running = try? await client.listPickleDaemons().children else { return }
        for child in running where child.sessionId == sessionId {
            // A daemon that is already gone, or already replaced by a newer generation, counts as released: so does any
            // answer the Host could not give, for the same reason.
            try? await client.releasePickleDaemon(sessionId: sessionId, generation: child.generation)
        }
    }
}
